package api

import (
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/store"
)

// NewStoreOwnershipResolver resolves legacy resource ownership from the
// business store so the identity policy can enforce server-side ownership on
// single-resource routes (batch downloads, request detail, price versions).
// Unknown ids return found=false and are denied by the policy.
func NewStoreOwnershipResolver(st *store.Store) identity.OwnershipResolver {
	return func(kind, id string) (identity.Ownership, bool) {
		own := identity.Ownership{FactoryID: domain.DefaultFactoryID}
		found := false
		st.Read(func(state *store.State) {
			found = false
			switch kind {
			case "batch":
				for _, b := range state.Batches {
					if b.ID == id {
						own.TenantID = b.TenantID
						found = true
						return
					}
				}
			case "request":
				for _, r := range state.Requests {
					if r.ID == id {
						own.TenantID = r.TenantID
						own.ProjectID = r.Project
						found = true
						return
					}
				}
			case "key":
				for _, k := range state.APIKeys {
					if k.ID == id {
						own.TenantID = k.TenantID
						own.ProjectID = k.Project
						found = true
						return
					}
				}
			case "order":
				for _, o := range state.Orders {
					if o.ID == id {
						own.TenantID = o.TenantID
						own.ProjectID = o.Project
						found = true
						return
					}
				}
			case "bill":
				for _, b := range state.Bills {
					if b.ID == id {
						own.TenantID = b.TenantID
						found = true
						return
					}
				}
			case "tenant":
				for _, t := range state.Tenants {
					if t.ID == id {
						own.TenantID = t.ID
						found = true
						return
					}
				}
			case "priceVersion":
				for _, pv := range state.PriceVersions {
					if pv.ID == id {
						found = true
						return
					}
				}
			case "product":
				for _, p := range state.Products {
					if p.ID == id {
						found = true
						return
					}
				}
			}
		})
		return own, found
	}
}

// AttachIdentity wires the store-backed ownership resolver into the identity
// service. Integration calls this once after constructing both the Server and
// the identity.Service, before serving requests. Required for single-resource
// legacy routes (e.g. batch downloads) to resolve ownership from the server.
func (s *Server) AttachIdentity(svc *identity.Service) {
	if svc == nil || s == nil || s.st == nil {
		return
	}
	svc.SetOwnershipResolver(NewStoreOwnershipResolver(s.st))
}