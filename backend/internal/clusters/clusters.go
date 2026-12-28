package clusters

import (
	"encoding/json"
	"fmt"
	"sync"

	"token-factory/internal/v21"
)

// Cluster is the mutable ComputeCluster aggregate. It embeds the v21 wire shape
// and adds readiness gates; a cluster is ready only when every gate passes and
// its members report joined (V21-09).
type Cluster struct {
	v21.ComputeCluster
	PodCIDR     string `json:"podCidr,omitempty"`
	ServiceCIDR string `json:"serviceCidr,omitempty"`
	// Readiness gates (each must pass before Ready; failing gates recorded).
	NetworkOK      bool     `json:"networkOk"`
	DNSOK          bool     `json:"dnsOk"`
	ImageOK        bool     `json:"imageOk"`
	StorageOK      bool     `json:"storageOk"`
	TimeSyncOK     bool     `json:"timeSyncOk"`
	DevicePluginOK bool     `json:"devicePluginOk"`
	SchedProbeOK   bool     `json:"schedProbeOk"`
	Faults         []string `json:"faults,omitempty"`

	// nodeRefs records the member node ids (projection of member records).
	NodeRefs []string `json:"nodeRefs,omitempty"`
	// SkippedNodes records requested nodes that could not join (conflict/unmanaged
	// with another cluster): the cluster is NOT ready while any are skipped.
	SkippedNodes []string `json:"skippedNodes,omitempty"`
	// Drift is the frozen conflict snapshot from periodic drift detection.
	Drift *Drift `json:"drift,omitempty"`
}

// Member is the mutable ClusterMember aggregate plus the observed device cards
// for this node inside the cluster.
type Member struct {
	v21.ClusterMember
	Cards        []string `json:"cards,omitempty"`        // observed device ids (from device plugin)
	MissingCards []string `json:"missingCards,omitempty"` // plugin did not expose these (V21-09)
	Ready        bool     `json:"ready"`
}

// NodeInventory is the minimal node/device view clusters needs. It is the seam the
// B track (inventory) fills in integration; the C slice seeds it directly.
type NodeInventory struct {
	NodeID  string   `json:"nodeId"`
	Machine string   `json:"machine"`
	Devices []string `json:"devices"`
}

// Group is the mutable ClusterGroup aggregate. Selector only produces candidate
// cards; actual members are GroupDevice records.
type Group struct {
	v21.ClusterGroup
}

// GroupDevice is one card's membership in a physical group over [From,To).
type GroupDevice struct {
	v21.GroupDevice
}

// Placement is the physical allocation aggregate (one replica -> one device set).
type Placement struct {
	v21.Placement
	SourceVersion string `json:"sourceVersion"` // placement input source version (供给/来源版本)
}

// state is the single mutable clusters image, guarded by Store.
type state struct {
	Clusters     map[string]*Cluster       `json:"clusters"`
	Members      map[string]*Member        `json:"members"`      // memberID -> member
	MemberByNode map[string]string         `json:"memberByNode"` // nodeID -> memberID (exclusive)
	Groups       map[string]*Group         `json:"groups"`
	GroupDevices map[string]*GroupDevice   `json:"groupDevices"` // deviceID -> group device (one physical group per window)
	Placements   map[string]*Placement     `json:"placements"`
	ByInstance   map[string]string         `json:"byInstance"` // instanceID -> placementID
	Nodes        map[string]*NodeInventory `json:"nodes"`
	Seq          int64                     `json:"seq"`
}

func newState() *state {
	return &state{
		Clusters:     map[string]*Cluster{},
		Members:      map[string]*Member{},
		MemberByNode: map[string]string{},
		Groups:       map[string]*Group{},
		GroupDevices: map[string]*GroupDevice{},
		Placements:   map[string]*Placement{},
		ByInstance:   map[string]string{},
		Nodes:        map[string]*NodeInventory{},
	}
}

// Store is clusters' single-writer in-memory persistence (isolated from store.State).
type Store struct {
	mu sync.RWMutex
	st *state
}

func NewStore() *Store { return &Store{st: newState()} }

func (s *Store) View(fn func(*state)) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	fn(s.st)
}

func (s *Store) Update(fn func(*state) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return fn(s.st)
}

func (s *Store) Snapshot() ([]byte, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return json.Marshal(s.st)
}

func (s *Store) Restore(b []byte) error {
	nst := newState()
	if err := json.Unmarshal(b, nst); err != nil {
		return fmt.Errorf("clusters: restore: %w", err)
	}
	fixState(nst)
	s.mu.Lock()
	s.st = nst
	s.mu.Unlock()
	return nil
}

func fixState(st *state) {
	if st.Clusters == nil {
		st.Clusters = map[string]*Cluster{}
	}
	if st.Members == nil {
		st.Members = map[string]*Member{}
	}
	if st.MemberByNode == nil {
		st.MemberByNode = map[string]string{}
	}
	if st.Groups == nil {
		st.Groups = map[string]*Group{}
	}
	if st.GroupDevices == nil {
		st.GroupDevices = map[string]*GroupDevice{}
	}
	if st.Placements == nil {
		st.Placements = map[string]*Placement{}
	}
	if st.ByInstance == nil {
		st.ByInstance = map[string]string{}
	}
	if st.Nodes == nil {
		st.Nodes = map[string]*NodeInventory{}
	}
}

func idAlloc(st *state, prefix string) string {
	st.Seq++
	return fmt.Sprintf("%s-%d", prefix, st.Seq)
}
