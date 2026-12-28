package store

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"token-factory/internal/platform"
)

func (s *Store) evidence(name string, source io.Reader) error {
	dir := s.path("quarantine")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, name+"-*")
	if err != nil {
		return err
	}
	_, err = io.Copy(f, source)
	if err = errors.Join(err, f.Sync(), f.Close(), syncDir(dir), syncDir(s.dir)); err != nil {
		return err
	}
	log.Printf("store recovery: quarantined %s at %s", name, f.Name())
	return nil
}

func (s *Store) isolate(name string) error {
	f, err := os.Open(s.path(name))
	if err != nil {
		return err
	}
	if err = errors.Join(s.evidence(name, f), f.Close()); err != nil {
		return err
	}
	if err = os.Remove(filepath.Clean(s.path(name))); err != nil {
		return err
	}
	return syncDir(s.dir)
}

func (s *Store) readSnapshot(name string) (platform.Snapshot, error) {
	var snap platform.Snapshot
	raw, err := os.ReadFile(s.path(name))
	if err != nil {
		return snap, err
	}
	if err = json.Unmarshal(raw, &snap); err != nil {
		return snap, err
	}
	sum := snap.Checksum
	snap.Checksum = ""
	actual, err := digest(snap)
	if err != nil || actual != sum || snap.SchemaVersion != platform.SchemaVersion || snap.Checkpoint == 0 {
		return snap, errors.New("invalid snapshot")
	}
	return snap, nil
}

func afterImage(c platform.Commit) platform.Snapshot {
	return platform.Snapshot{SchemaVersion: c.SchemaVersion, Checkpoint: c.Sequence, State: c.State, Receipts: c.Receipts, Outbox: c.Outbox, Inbox: c.Inbox}
}

// snapshotAt returns a valid snapshot candidate anchored at the given checkpoint.
func snapshotAt(candidates map[string]platform.Snapshot, seq uint64) (platform.Snapshot, bool) {
	for _, snap := range candidates {
		if snap.Checkpoint == seq {
			return snap, true
		}
	}
	return platform.Snapshot{}, false
}

func mustDigest(v any) string {
	d, _ := digest(v)
	return d
}

func (s *Store) corrupt(reason string) error {
	log.Printf("store recovery halted: %s", reason)
	_, err := s.journal.Seek(0, io.SeekStart)
	if err == nil {
		err = s.evidence(platform.JournalFile, s.journal)
	}
	// Leave the original in place so another startup cannot mistake this for a fresh store.
	return errors.Join(errors.New(reason), err)
}

func (s *Store) recover() error {
	var err error
	s.journal, err = os.OpenFile(s.path(platform.JournalFile), os.O_RDWR|os.O_APPEND, 0600)
	if err != nil {
		return fmt.Errorf("missing or unreadable full journal: %w", err)
	}
	for _, name := range []string{"snapshot.tmp", "head.tmp", journalCompactTmp} {
		if _, err = os.Lstat(s.path(name)); err == nil {
			if err = s.isolate(name); err != nil {
				return err
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	var lower uint64
	data, err := os.ReadFile(s.path("head"))
	if err == nil {
		lower, err = strconv.ParseUint(strings.TrimSpace(string(data)), 10, 64)
		if err != nil || lower == 0 {
			return errors.New("invalid durable sequence")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	candidates := map[string]platform.Snapshot{}
	for _, name := range []string{platform.PreviousFile, platform.SnapshotFile} {
		snap, err := s.readSnapshot(name)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			if err = s.isolate(name); err != nil {
				return err
			}
			continue
		}
		candidates[name] = snap
		lower = max(lower, snap.Checkpoint)
	}
	reader := bufio.NewReader(s.journal)
	var doc map[string]any
	var checkpoint uint64
	var offset int64
	var previous string
	for {
		line, err := reader.ReadBytes('\n')
		if err == io.EOF {
			if checkpoint == 0 || checkpoint < lower {
				return s.corrupt("missing committed records")
			}
			if len(line) > 0 {
				if err = s.evidence("journal-tail", bytes.NewReader(line)); err != nil {
					return err
				}
				if err = s.journal.Truncate(offset); err != nil {
					return err
				}
			}
			break
		}
		if err != nil {
			return err
		}
		offset += int64(len(line))
		var c platform.Commit
		if json.Unmarshal(line, &c) != nil || c.SchemaVersion != platform.SchemaVersion {
			return s.corrupt("invalid record or unknown journal version")
		}
		sum := c.Checksum
		c.Checksum = ""
		actual, err := digest(c)
		if err != nil || actual != sum {
			return s.corrupt("journal checksum mismatch")
		}
		if checkpoint == c.Sequence && previous == sum {
			continue
		}
		// A compacted journal may start at a baseline sequence > 1 instead of
		// replaying from 1. That is only provable when a snapshot at the same
		// checkpoint exists and matches the baseline record byte-for-byte, so a
		// partial or tampered skip still refuses to restore.
		if checkpoint == 0 && c.Sequence > 1 {
			if snap, ok := snapshotAt(candidates, c.Sequence); ok {
				expected := afterImage(c)
				if a, _ := digest(snap); a != "" && a == mustDigest(expected) {
					previous = sum
					doc = docOf(snap)
					checkpoint = snap.Checkpoint
					continue
				}
			}
			return s.corrupt("journal starts beyond a verifiable snapshot checkpoint")
		}
		if c.Sequence != checkpoint+1 {
			return s.corrupt("conflicting or non-contiguous journal sequence")
		}
		previous = sum
		if c.Base != 0 || len(c.Delta) > 0 {
			if c.Base != checkpoint || doc == nil {
				return s.corrupt("delta base mismatch")
			}
			dl, err := decodeAny(c.Delta)
			if err != nil {
				return s.corrupt("invalid delta payload")
			}
			nd, ok := applyDelta(doc, dl).(map[string]any)
			if !ok {
				return s.corrupt("delta application failed")
			}
			doc = nd
			checkpoint = c.Sequence
		} else {
			img := afterImage(c)
			doc = docOf(img)
			checkpoint = c.Sequence
			// Full-image records are the only byte-exact anchors: verify against a
			// candidate snapshot at the same checkpoint, and isolate a mismatch.
			for name, snap := range candidates {
				if snap.Checkpoint != c.Sequence {
					continue
				}
				a, _ := digest(snap)
				b, _ := digest(img)
				if a != b {
					if err = s.isolate(name); err != nil {
						return err
					}
				} else {
					doc = docOf(snap)
				}
			}
		}
	}
	stateBytes, err := marshalAny(doc["state"])
	if err != nil {
		return s.corrupt("state reconstruction failed")
	}
	receipts, err := fromAnySlice[platform.Receipt](doc["receipts"])
	if err != nil {
		return s.corrupt("receipt reconstruction failed")
	}
	outbox, err := fromAnySlice[platform.Outbox](doc["outbox"])
	if err != nil {
		return s.corrupt("outbox reconstruction failed")
	}
	inbox, err := fromAnySlice[platform.Inbox](doc["inbox"])
	if err != nil {
		return s.corrupt("inbox reconstruction failed")
	}
	image := platform.Snapshot{
		SchemaVersion: platform.SchemaVersion,
		Checkpoint:    checkpoint,
		State:         stateBytes,
		Receipts:      receipts,
		Outbox:        outbox,
		Inbox:         inbox,
	}
	if _, err = decode(image.State); err != nil {
		return s.corrupt("invalid state image")
	}
	if err = s.journal.Sync(); err != nil {
		return err
	}
	if err = s.mark(image.Checkpoint); err != nil {
		return err
	}
	s.image = image
	s.live = image.State
	s.rebuildReceiptIndex()
	if info, err := s.journal.Stat(); err == nil {
		s.pending = info.Size()
		s.journalSize = info.Size()
	}
	return nil
}
