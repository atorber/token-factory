package store

import (
	"encoding/json"
	"errors"
	"log"
	"os"

	"token-factory/internal/platform"
)

// M2-E platform capacity governance.
//
// The M0/M1 single-writer journal (commits.jsonl) embeds a full post-image of
// State plus the complete Receipts/Outbox/Inbox indexes into every record. As
// the retained indexes grow, each appended record grows with them, so a keyed
// commit workload accumulates log bytes in O(n^2) (see M1-RESULTS.md §3).
//
// This file decouples durable capacity from per-commit growth without changing
// the record/snapshot exchange format or any committed read/write semantics:
//
//  1. The journal keeps the same platform.Commit layout (full post-image) so
//     old m0 directories, the four T20 fault stages, and the recovery verifier
//     are untouched.
//  2. Once the bytes appended since the last compaction cross a threshold, the
//     whole journal is collapsed into a single baseline record (the current
//     post-image) and atomically swapped over commits.jsonl, after a durable
//     snapshot of the same image is written. On-disk growth therefore becomes
//     O(n) (snapshot + bounded segment) instead of O(n^2).
//  3. Every step is a temp-write + fsync + rename; a crash in any window leaves
//     either the old full journal or the new baseline plus snapshot, both of
//     which recovery can prove complete. Compaction is an optimization: a
//     failure after the commit is already durable only defers the next attempt.

// journalCompactTmp is the scratch file used to rebuild the journal atomically.
const journalCompactTmp = "commits.jsonl.compact"

// compactThreshold is the journal byte gap that triggers automatic compaction.
// It is a package var so capacity/QA tests can lower it deterministically, and
// defaults high enough that the existing T20 fault/corruption suites (whose
// journals stay below ~1 MiB) keep their exact full-log expectations.
var compactThreshold int64 = 4 << 20

// Compact collapses the journal to a single baseline record and refreshes the
// snapshot now. It is the deterministic entry point for QA and integration;
// automatic compaction runs the same path under the writer lock.
func (s *Store) Compact() error {
	s.writer.Lock()
	defer s.writer.Unlock()
	if s.stopped != nil {
		return s.stopped
	}
	if s.dir == "" {
		return nil
	}
	return s.compact()
}

// maybeCompact runs after a successful publish (writer lock held). Compaction
// failures do not fail the commit: the record is already durable, and the next
// publish retries. The error is logged for observability only.
func (s *Store) maybeCompact() {
	if s.dir == "" || s.pending < compactThreshold {
		return
	}
	if err := s.compact(); err != nil {
		log.Printf("store compaction deferred: %v", err)
	}
}

// compact rewrites the journal as a single baseline record representing the
// current image and refreshes the snapshot to match. Callers hold the writer
// lock. It must never truncate commits.jsonl in place: the replacement is
// written to a temp file and atomically renamed, so an interrupted compaction
// always leaves a complete, recoverable journal (old full log or new baseline).
func (s *Store) compact() error {
	// 1. Persist the latest post-image as an independent snapshot first. If the
	// journal swap below never happens, recovery still has the full log and can
	// cross-check against this snapshot at the checkpoint sequence.
	if err := s.checkpoint(); err != nil {
		return err
	}

	// 2. Build the baseline record from the snapshot image. Events are the
	// per-commit increment and are not used by recovery (afterImage reads
	// State/Receipts/Outbox/Inbox), so an empty slice is sufficient.
	record := platform.Commit{
		SchemaVersion: s.image.SchemaVersion,
		Sequence:      s.image.Checkpoint,
		State:         s.image.State,
		Receipts:      s.image.Receipts,
		Outbox:        s.image.Outbox,
		Inbox:         s.image.Inbox,
		Events:        []platform.Event{},
	}
	sum, err := digest(record)
	if err != nil {
		return err
	}
	record.Checksum = sum
	line, err := json.Marshal(record)
	if err != nil {
		return err
	}
	if secretPattern.Match(line) {
		return ErrSensitive
	}
	line = append(line, '\n')

	// 3. Write the baseline to a scratch file (overwrite, not EXCL: a stale
	// scratch file from an earlier crash is always safe to replace).
	tmp := s.path(journalCompactTmp)
	if err = writeFileSync(tmp, line); err != nil {
		return err
	}
	defer os.Remove(tmp)

	// 4. Fault window: crash/error before the journal swap leaves the old full
	// journal in place.
	if err = s.fault(platform.BeforeRename); err != nil {
		return err
	}
	if err = os.Rename(tmp, s.path(platform.JournalFile)); err != nil {
		return err
	}
	if err = syncDir(s.dir); err != nil {
		return err
	}

	// 5. Fault window: crash after the swap but before the durable head is
	// re-asserted. head already equals the baseline checkpoint (the last append
	// marked it), so recovery of the baseline is still provable.
	if err = s.fault(platform.BeforeRename); err != nil {
		return err
	}

	// 6. Reopen the append descriptor onto the new (small) journal inode.
	if err = s.journal.Close(); err != nil {
		return err
	}
	s.journal, err = os.OpenFile(s.path(platform.JournalFile), os.O_RDWR|os.O_APPEND, 0600)
	if err != nil {
		return err
	}

	// 7. Re-assert the durable sequence lower bound equal to the baseline.
	if err = s.mark(s.image.Checkpoint); err != nil {
		return err
	}
	s.pending = int64(len(line))
	s.journalSize = int64(len(line))
	return nil
}

// writeFileSync writes data to path atomically-ish (truncate, fsync, close).
func writeFileSync(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	return errors.Join(err, f.Close())
}
