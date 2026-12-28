package clusters

import (
	"errors"
	"fmt"
	"sync"
)

// ClusterObs is what the adapter reports for a cluster lifecycle step: the
// observed cluster UID and, for a join/inspect, the per-member device cards and
// readiness gates.
type ClusterObs struct {
	ClusterUID     string   `json:"clusterUid"`
	MemberUID      string   `json:"memberUid,omitempty"`
	Cards          []string `json:"cards,omitempty"`
	NetworkOK      bool     `json:"networkOk"`
	DNSOK          bool     `json:"dnsOk"`
	ImageOK        bool     `json:"imageOk"`
	StorageOK      bool     `json:"storageOk"`
	TimeSyncOK     bool     `json:"timeSyncOk"`
	DevicePluginOK bool     `json:"devicePluginOk"`
	SchedProbeOK   bool     `json:"schedProbeOk"`
}

// ClusterAdapter models the Kubernetes control plane (05 §3). Every identifier is
// virtual; no real kubeconfig or cluster is touched.
type ClusterAdapter interface {
	Create(spec ClusterSpec) (ClusterObs, error)
	Join(clusterUID, nodeID, role string) (ClusterObs, error)
	Drain(clusterUID, nodeID string) error
	Leave(clusterUID, nodeID string) error
	Upgrade(clusterUID, version string) error
	Inspect(clusterUID, nodeID string) (ClusterObs, error)
}

// ClusterSpec is the create-cluster request the adapter sees.
type ClusterSpec struct {
	Name         string   `json:"name"`
	K8sVersion   string   `json:"k8sVersion"`
	PodCIDR      string   `json:"podCidr"`
	ServiceCIDR  string   `json:"serviceCidr"`
	NodeIDs      []string `json:"nodeIds"`
	ControlNodes []string `json:"controlNodes"`
}

// Sentinel adapter faults (classified into frozen codes by the Service).
var (
	errAddrConflict = errors.New("clusters: address segment conflict")
	errGPUInvisible = errors.New("clusters: device plugin missing card")
	errLeaveTimeout = errors.New("clusters: leave timed out")
)

// MockCluster is the fault-injectable virtual Kubernetes adapter (V21-07/08/09/19).
type MockCluster struct {
	mu sync.Mutex
	// address-segment registry: a cluster whose PodCIDR/ServiceCIDR overlaps an
	// existing one triggers errAddrConflict (D-20 / V21-09).
	usedPodCIDR map[string]string // cidr -> clusterUID
	usedSvcCIDR map[string]string // cidr -> clusterUID
	// Faults
	JoinFailures  map[string]int      // nodeID -> times to fail before succeeding (partial join, V21-08)
	MissingCards  map[string][]string // nodeID -> device ids the plugin does NOT expose (V21-09)
	NetworkFault  bool                // cluster network gate fails
	DNSFault      bool
	ImageFault    bool
	StorageFault  bool
	TimeSyncFault bool
	SchedFault    bool
	DrainTimeout  map[string]bool // nodeID -> drain times out (V21-19)
	uidSeq        int
}

func NewMockCluster() *MockCluster {
	return &MockCluster{
		usedPodCIDR:  map[string]string{},
		usedSvcCIDR:  map[string]string{},
		JoinFailures: map[string]int{},
		MissingCards: map[string][]string{},
		DrainTimeout: map[string]bool{},
	}
}

func (m *MockCluster) Create(spec ClusterSpec) (ClusterObs, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if spec.PodCIDR != "" {
		if uid, ok := m.usedPodCIDR[spec.PodCIDR]; ok && uid != "" {
			return ClusterObs{}, errAddrConflict
		}
	}
	if spec.ServiceCIDR != "" {
		if uid, ok := m.usedSvcCIDR[spec.ServiceCIDR]; ok && uid != "" {
			return ClusterObs{}, errAddrConflict
		}
	}
	m.uidSeq++
	uid := fmt.Sprintf("k8s-uid-%d", m.uidSeq)
	if spec.PodCIDR != "" {
		m.usedPodCIDR[spec.PodCIDR] = uid
	}
	if spec.ServiceCIDR != "" {
		m.usedSvcCIDR[spec.ServiceCIDR] = uid
	}
	return ClusterObs{ClusterUID: uid, NetworkOK: !m.NetworkFault, DNSOK: !m.DNSFault, ImageOK: !m.ImageFault, StorageOK: !m.StorageFault, TimeSyncOK: !m.TimeSyncFault, DevicePluginOK: true, SchedProbeOK: !m.SchedFault}, nil
}

func (m *MockCluster) Join(clusterUID, nodeID, role string) (ClusterObs, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.JoinFailures[nodeID] > 0 {
		m.JoinFailures[nodeID]--
		return ClusterObs{}, errGPUInvisible // modeled as a join step failure
	}
	cards := m.cardsFor(nodeID)
	_ = role
	return ClusterObs{
		ClusterUID:     clusterUID,
		MemberUID:      "member-" + nodeID,
		Cards:          cards,
		NetworkOK:      !m.NetworkFault,
		DNSOK:          !m.DNSFault,
		ImageOK:        !m.ImageFault,
		StorageOK:      !m.StorageFault,
		TimeSyncOK:     !m.TimeSyncFault,
		DevicePluginOK: len(m.MissingCards[nodeID]) == 0,
		SchedProbeOK:   !m.SchedFault,
	}, nil
}

func (m *MockCluster) cardsFor(nodeID string) []string {
	// The adapter only knows the device inventory already registered in the
	// Service; the Service passes the device list via Join in the real slice.
	// Here the mock returns a placeholder; the Service overrides Cards with the
	// real inventory minus MissingCards.
	missing := map[string]bool{}
	for _, d := range m.MissingCards[nodeID] {
		missing[d] = true
	}
	_ = missing
	return nil
}

// Missing returns the missing device ids for a node.
func (m *MockCluster) Missing(nodeID string) []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string{}, m.MissingCards[nodeID]...)
}

func (m *MockCluster) Drain(clusterUID, nodeID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.DrainTimeout[nodeID] {
		return errLeaveTimeout
	}
	_ = clusterUID
	return nil
}

func (m *MockCluster) Leave(clusterUID, nodeID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	_ = clusterUID
	_ = nodeID
	return nil
}

func (m *MockCluster) Upgrade(clusterUID, version string) error {
	_ = clusterUID
	_ = version
	return nil
}

func (m *MockCluster) Inspect(clusterUID, nodeID string) (ClusterObs, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	_ = clusterUID
	return ClusterObs{
		ClusterUID:     clusterUID,
		MemberUID:      "member-" + nodeID,
		NetworkOK:      !m.NetworkFault,
		DNSOK:          !m.DNSFault,
		ImageOK:        !m.ImageFault,
		StorageOK:      !m.StorageFault,
		TimeSyncOK:     !m.TimeSyncFault,
		DevicePluginOK: len(m.MissingCards[nodeID]) == 0,
		SchedProbeOK:   !m.SchedFault,
	}, nil
}
