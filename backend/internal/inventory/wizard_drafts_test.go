package inventory

import "testing"

// TestWizardDraftSixStepsExtension verifies the V21-25 build-draft extension:
// steps 3-6 persist only object references and progress, never credentials,
// and restoring keeps earlier references while allowing step rewinds.
func TestWizardDraftSixStepsExtension(t *testing.T) {
	svc, _, ga := svcWithR24(t)
	const subject = "u-ops"
	grantFactoryOps(ga, subject)

	// Nested credential-shaped key is rejected recursively.
	for _, raw := range []string{
		`{"factoryId":"f","progress":{"credentialRef":"x"}}`,
		`{"factoryId":"f","notes":[{"apiKeyId":"k"}]}`,
		`{"factoryId":"f","progress":{"skuCode":"tf-general","rpm":"600"}}`,
	} {
		err := ValidateDraftPayload([]byte(raw))
		if raw == `{"factoryId":"f","progress":{"skuCode":"tf-general","rpm":"600"}}` {
			if err != nil {
				t.Fatalf("non-credential progress must be allowed: %v", err)
			}
			continue
		}
		if err == nil {
			t.Fatalf("credential-shaped payload must be rejected: %s", raw)
		}
	}

	d, err := svc.CreateDraft(ctx(), testOp("wdr1"), subject, DraftInput{
		FactoryID: FixtureFactoryID, Step: StepCenterFactory, CenterID: FixtureCenterID,
		VerifiedRevisions: map[string]uint64{FixtureCenterID: 1},
	})
	if err != nil {
		t.Fatalf("create draft: %v", err)
	}
	d, err = svc.UpdateDraft(ctx(), testOp("wdr2"), subject, FixtureFactoryID, d.ID, DraftInput{
		FactoryID: FixtureFactoryID, Step: StepTakeover, NodeIDs: []string{"node-a1"},
		DeviceIDs:      []string{"dev-node-a1-0", "dev-node-a1-1"},
		CompletedSteps: []string{StepCenterFactory, StepNodeDelivery}, Progress: map[string]string{"selfCheck": "passed"},
	})
	if err != nil {
		t.Fatalf("update draft step 3: %v", err)
	}
	d, err = svc.UpdateDraft(ctx(), testOp("wdr3"), subject, FixtureFactoryID, d.ID, DraftInput{
		FactoryID: FixtureFactoryID, Step: StepService, ClusterID: "clu-1", GroupID: "grp-1",
		RecipeID: "rcp-1", BaselineID: "bsl-1", LineID: "line-1", LineRevisionID: "rev-1",
		PlacementID: "lp-1", BindingID: "sb-1", ContractID: "ctr-1", ProductID: "rp-1", TraceID: "req-1",
		CompletedSteps: []string{StepCenterFactory, StepNodeDelivery, StepTakeover, StepCluster, StepLine},
		Progress:       map[string]string{"servicePublished": "yes", "contractActive": "yes", "firstCallCost": "4.00"},
	})
	if err != nil {
		t.Fatalf("update draft step 6: %v", err)
	}
	res, err := svc.GetDraft(ctx(), subject, FixtureFactoryID, d.ID)
	if err != nil {
		t.Fatalf("resume draft: %v", err)
	}
	got := res.Draft
	if got.Step != StepService || got.ClusterID != "clu-1" || got.GroupID != "grp-1" ||
		got.RecipeID != "rcp-1" || got.BaselineID != "bsl-1" || got.LineID != "line-1" ||
		got.LineRevisionID != "rev-1" || got.PlacementID != "lp-1" || got.BindingID != "sb-1" ||
		got.ContractID != "ctr-1" || got.ProductID != "rp-1" || got.TraceID != "req-1" ||
		len(got.DeviceIDs) != 2 || got.Progress["firstCallCost"] != "4.00" || len(got.CompletedSteps) != 5 {
		t.Fatalf("restored draft lost refs/progress: %+v", got)
	}
	if !res.PermissionOK || len(res.StaleRevisions) != 0 {
		t.Fatalf("resume stale/permission: %+v", res)
	}
	// Back to step 2 must keep all previously created object references.
	back, err := svc.UpdateDraft(ctx(), testOp("wdr4"), subject, FixtureFactoryID, d.ID, DraftInput{Step: StepTakeover})
	if err != nil {
		t.Fatalf("rewind: %v", err)
	}
	if back.LineID != "line-1" || back.ContractID != "ctr-1" || back.TraceID != "req-1" {
		t.Fatalf("rewind must not undo created refs: %+v", back)
	}
	// Invalid step rejected.
	if _, err := svc.UpdateDraft(ctx(), testOp("wdr5"), subject, FixtureFactoryID, d.ID, DraftInput{Step: "step_unknown"}); err == nil {
		t.Fatal("unknown wizard step must be rejected")
	}
}

// TestNodeForOnboarding verifies the bridge lookup returns the accepted node and
// its device ids for step 3 without exposing any raw credential.
func TestNodeForOnboarding(t *testing.T) {
	svc, _, _ := svcWithR24(t)
	n, devs, ok := svc.NodeForOnboarding("node-a1", FixtureFactoryID)
	if !ok || n.ID != "node-a1" || len(devs) == 0 {
		t.Fatalf("onboarding node lookup: ok=%v node=%q devices=%d", ok, n.ID, len(devs))
	}
	if _, _, ok := svc.NodeForOnboarding("node-missing", FixtureFactoryID); ok {
		t.Fatal("missing node must not resolve")
	}
}
