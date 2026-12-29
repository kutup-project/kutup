//! Local sharing endpoints — mirrors the share-related methods of `client.go`.

use anyhow::Result;
use reqwest::Method;

use super::{
    AccountLookup, Client, FederatedShareRequest, FederatedShareResponse, PublicShareRequest,
    PublicShareResponse, ShareInvitations, ShareRequest,
};

impl Client {
    /// Shares a collection with another local user. Mirrors `ShareCollection`.
    pub fn share_collection(&self, collection_id: &str, req: &ShareRequest) -> Result<()> {
        let resp = self
            .request(
                Method::POST,
                &format!("/drive/collections/{collection_id}/share"),
            )
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(req)
            .send()?;
        super::check_ok(resp)
    }

    /// What others here shared with this account and waits for its answer.
    pub fn share_invitations(&self) -> Result<ShareInvitations> {
        super::decode_json(
            self.request(Method::GET, "/drive/shared-with-me/invitations")
                .send()?,
        )
    }

    pub fn accept_share(&self, share_id: &str) -> Result<()> {
        super::check_ok(
            self.request(
                Method::POST,
                &format!("/drive/shared-with-me/{share_id}/accept"),
            )
            .send()?,
        )
    }

    /// Declines an invitation, or leaves what was accepted.
    pub fn give_up_share(&self, share_id: &str) -> Result<()> {
        super::check_ok(
            self.request(Method::DELETE, &format!("/drive/shared-with-me/{share_id}"))
                .send()?,
        )
    }

    /// Shares a collection with a user on another server. Mirrors `ShareFederated`.
    pub fn share_federated(
        &self,
        collection_id: &str,
        req: &FederatedShareRequest,
    ) -> Result<FederatedShareResponse> {
        let resp = self
            .request(
                Method::POST,
                &format!("/drive/collections/{collection_id}/federated-shares"),
            )
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(req)
            .send()?;
        super::decode_json(resp)
    }

    /// Creates a public link share. Mirrors `CreatePublicShare`.
    pub fn create_public_share(&self, req: &PublicShareRequest) -> Result<PublicShareResponse> {
        let resp = self
            .request(Method::POST, "/drive/public-links/")
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(req)
            .send()?;
        super::decode_json(resp)
    }

    /// An account and its Drive keys by its Kutup address, here or through
    /// its server: the one name lookup.
    pub fn get_user_by_address(&self, address: &str) -> Result<AccountLookup> {
        let resp = self
            .request(
                Method::GET,
                &format!("/accounts/by-address/{}", super::path_segment(address)),
            )
            .send()?;
        super::decode_json(resp)
    }

    /// An account by its permanent id, here or through its server: its
    /// address now (shown only) and its keys.
    pub fn get_account(
        &self,
        person: &kutup_crypto::account_ref::AccountRef,
    ) -> Result<AccountLookup> {
        let resp = self
            .request(
                Method::GET,
                &format!("/accounts/{}", super::path_segment(&person.account_id)),
            )
            .query(&[("server", person.server.as_str())])
            .send()?;
        super::decode_json(resp)
    }
}
