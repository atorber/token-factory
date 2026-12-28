package store

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"

	"token-factory/internal/platform"
)

var ErrLegacy = errors.New("legacy state.json is read-only: run cmd/migrate --mode check or --mode dry-run; M0 forbids apply")

func Open(path string, hook platform.FaultHook) (opened *Store, openErr error) {
	return OpenWithSeed(path, hook, DefaultSeedState)
}

// OpenWithSeed never evaluates seed during recovery or legacy preflight.
func OpenWithSeed(path string, hook platform.FaultHook, seed func() *State) (opened *Store, openErr error) {
	s := &Store{}
	if path != "" {
		parent := filepath.Dir(path)
		if err := os.MkdirAll(parent, 0700); err != nil {
			return nil, err
		}
		lock, err := os.Open(parent)
		if err != nil {
			return nil, err
		}
		s.lock = lock
		defer func() {
			if opened == nil {
				s.Close()
			}
		}()
		if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
			return nil, fmt.Errorf("exclusive store lock: %w", err)
		}
		entries, err := os.ReadDir(parent)
		if err != nil {
			return nil, err
		}
		s.dir = filepath.Join(parent, "m0")
		if len(entries) != 0 {
			info, err := os.Lstat(s.dir)
			if errors.Is(err, os.ErrNotExist) {
				if _, err = os.Lstat(path); err == nil {
					return nil, ErrLegacy
				}
				return nil, errors.New("refusing seed in nonempty data directory")
			}
			if err != nil {
				return nil, err
			}
			if !info.IsDir() {
				return nil, os.ErrInvalid
			}
			if err = s.recover(); err != nil {
				return nil, err
			}
			s.hook = hook
			return s, nil
		}
		if err = os.Mkdir(s.dir, 0700); err != nil {
			return nil, err
		}
		if err = lock.Sync(); err != nil {
			return nil, err
		}
		s.journal, err = os.OpenFile(s.path(platform.JournalFile), os.O_CREATE|os.O_EXCL|os.O_RDWR|os.O_APPEND, 0600)
		if err != nil {
			return nil, err
		}
		if err = syncDir(s.dir); err != nil {
			return nil, err
		}
	}
	// Bootstrap is durable before enabling instance-level failure injection.
	if err := s.publish(seed(), platform.Snapshot{}, nil); err != nil {
		return nil, err
	}
	if err := s.checkpoint(); err != nil {
		return nil, err
	}
	s.fresh = true
	s.hook = hook
	s.rebuildReceiptIndex()
	return s, nil
}

func (s *Store) path(file string) string { return filepath.Join(s.dir, file) }

// insertChecksum splices sum into the encoded "checksum":"" field of a marshaled
// platform.Commit. It returns nil if the field span is not the expected empty
// string (caller falls back to a full re-marshal).
func insertChecksum(raw []byte, sum string) []byte {
	members, ok := (jsonScanner{raw}).members()
	if !ok {
		return nil
	}
	for _, m := range members {
		if string(raw[m.keyStart:m.keyEnd]) != `"checksum"` {
			continue
		}
		if m.valEnd-m.valStart != 2 || raw[m.valStart] != '"' || raw[m.valStart+1] != '"' {
			return nil
		}
		out := make([]byte, 0, len(raw)+len(sum))
		out = append(out, raw[:m.valStart]...)
		out = append(out, '"')
		out = append(out, sum...)
		out = append(out, '"')
		out = append(out, raw[m.valEnd:]...)
		return out
	}
	return nil
}

// mightMatchSecret is an exact, allocation-free superset test for secretPattern:
// under (?i) a match requires one of the literals "sk-", "bearer" or "akia".
func mightMatchSecret(b []byte) bool {
	return containsFold(b, "sk-") || containsFold(b, "bearer") || containsFold(b, "akia")
}

func containsFold(b []byte, s string) bool {
	n := len(s)
	for i := 0; i+n <= len(b); i++ {
		ok := true
		for j := 0; j < n; j++ {
			c := b[i+j]
			if c >= 'A' && c <= 'Z' {
				c += 'a' - 'A'
			}
			if c != s[j] {
				ok = false
				break
			}
		}
		if ok {
			return true
		}
	}
	return false
}

func syncDir(path string) error {
	d, err := os.Open(path)
	if err != nil {
		return err
	}
	return errors.Join(d.Sync(), d.Close())
}

func digest(v any) (string, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(b)), nil
}

func syncFile(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	return errors.Join(err, f.Close())
}

func (s *Store) fault(stage platform.Stage) error {
	if s.hook == nil {
		return nil
	}
	return s.hook(stage)
}

// A durable lower bound distinguishes torn unacknowledged appends from
// truncation of previously published records, even between checkpoints.
func (s *Store) mark(sequence uint64) error {
	tmp := s.path("head.tmp")
	if err := syncFile(tmp, []byte(fmt.Sprintf("%d\n", sequence))); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.path("head")); err != nil {
		return err
	}
	return syncDir(s.dir)
}

func (s *Store) appendRecord(c platform.Commit) error {
	// One json.Marshal serves both the checksum (computed over the empty-checksum
	// encoding, per the M0 contract) and the journal line: the checksum field is
	// spliced into the exact encoded span instead of re-marshaling the commit.
	c.Checksum = ""
	raw, err := json.Marshal(c)
	if err != nil {
		return err
	}
	sum := fmt.Sprintf("%x", sha256.Sum256(raw))
	line := insertChecksum(raw, sum)
	if line == nil {
		c.Checksum = sum
		line, err = json.Marshal(c)
		if err != nil {
			return err
		}
	}
	// The regex is only needed when one of its required literals is present
	// (case-insensitive); this is an exact superset pre-filter for secretPattern.
	if mightMatchSecret(line) && secretPattern.Match(line) {
		return ErrSensitive
	}
	if s.dir == "" {
		return nil
	}
	if err = s.fault(platform.BeforeAppend); err != nil {
		return err
	}
	if _, err = s.journal.Write(line); err == nil {
		err = s.fault(platform.BeforeSync)
	}
	// A process killed at BeforeSync leaves an unterminated, uncommitted tail.
	if err == nil {
		_, err = s.journal.Write([]byte{'\n'})
	}
	if err != nil {
		if rollback := errors.Join(s.journal.Truncate(s.journalSize), s.journal.Sync()); rollback != nil {
			s.stopped = errors.Join(err, rollback)
			return s.stopped
		}
		return err
	}
	if err = s.journal.Sync(); err == nil {
		err = s.fault(platform.AfterSync)
	}
	if err != nil {
		s.stopped = fmt.Errorf("commit outcome uncertain, reopen store: %w", err)
		return s.stopped
	}
	s.journalSize += int64(len(line) + 1)
	s.pending += int64(len(line) + 1)
	return nil
}

func (s *Store) Checkpoint() error {
	s.writer.Lock()
	defer s.writer.Unlock()
	if s.stopped != nil {
		return s.stopped
	}
	return s.checkpoint()
}

func (s *Store) checkpoint() error {
	if s.dir == "" {
		return nil
	}
	snap := s.image
	snap.Checksum = ""
	sum, err := digest(snap)
	if err != nil {
		return err
	}
	snap.Checksum = sum
	b, err := json.Marshal(snap)
	if err != nil {
		return err
	}
	tmp := s.path("snapshot.tmp")
	if err = syncFile(tmp, b); err != nil {
		return err
	}
	defer os.Remove(tmp)
	if err = s.fault(platform.BeforeRename); err != nil {
		return err
	}
	current := s.path(platform.SnapshotFile)
	if _, err = s.readSnapshot(platform.SnapshotFile); err == nil {
		if err = os.Rename(current, s.path(platform.PreviousFile)); err != nil {
			return err
		}
		if err = syncDir(s.dir); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		if err = s.isolate(platform.SnapshotFile); err != nil {
			return err
		}
	}
	if err = os.Rename(tmp, current); err != nil {
		return err
	}
	if err = syncDir(s.dir); err != nil {
		return err
	}
	// Checkpoints refresh the durable sequence lower bound in the deferred-head
	// scheme so a later journal truncation below this checkpoint is still caught.
	return s.mark(s.image.Checkpoint)
}
