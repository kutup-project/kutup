//! Incoming Drive shares through the local unified-federation adapter.

use anyhow::Result;
use reqwest::blocking::multipart::{Form, Part};
use reqwest::Method;
use serde::{Deserialize, Serialize};

use super::{Client, File};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingShare {
    pub id: String,
    #[serde(default)]
    pub remote_domain: String,
    #[serde(default)]
    pub remote_collection_id: String,
    #[serde(default)]
    pub named_share_envelope: String,
    #[serde(default)]
    pub name_envelope: String,
    #[serde(default)]
    pub key_epoch: u32,
    #[serde(default)]
    pub name_revision: u64,
    #[serde(default)]
    pub epoch_statement: String,
    #[serde(default)]
    pub epoch_statement_hash: String,
    #[serde(default)]
    pub owner_account_id: String,
    #[serde(default)]
    pub owner_account: String,
    #[serde(default)]
    pub owner_incarnation_id: String,
    #[serde(default)]
    pub owner_signing_public_key: String,
    #[serde(default)]
    pub owner_authority_public_key: String,
    #[serde(default)]
    pub can_upload: bool,
    #[serde(default)]
    pub can_delete: bool,
    #[serde(default)]
    pub upload_quota_bytes: Option<i64>,
    #[serde(default)]
    pub created_at: String,
}

/// Mirrors the remote `UploadShareFile` response (`{id}` or empty).
#[derive(Debug, Default, Deserialize)]
pub struct ProxyUploadResponse {
    #[serde(default)]
    pub id: String,
}

/// One folder below a federated share, its key under its parent's.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderBelow {
    pub id: String,
    pub parent_id: String,
    pub name_envelope: String,
    pub name_revision: u64,
    pub key_epoch: u32,
    pub epoch_statement: String,
    pub epoch_statement_hash: String,
    pub parent_key_envelope: String,
    pub parent_key_epoch: u32,
}

/// A route of a federated share, for the shared folder or one below it.
pub fn in_share(share_id: &str, what: &str, folder: Option<&str>) -> String {
    let path = format!("/drive/federation/folder-shares/{share_id}/{what}");
    match folder {
        Some(id) => format!("{path}?folder={id}"),
        None => path,
    }
}

impl Client {
    /// Lists accepted federated shares. Mirrors `ListIncomingShares`.
    pub fn list_incoming_shares(&self) -> Result<Vec<IncomingShare>> {
        let resp = self
            .request(Method::GET, "/drive/federation/folder-shares")
            .send()?;
        super::decode_json(resp)
    }

    /// Accepts a parsed canonical-domain/capability invite.
    pub fn add_incoming_share(&self, server: &str, capability: &str) -> Result<IncomingShare> {
        let resp = self
            .request(Method::POST, "/drive/federation/folder-shares")
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(&serde_json::json!({ "server": server, "capability": capability }))
            .send()?;
        super::decode_json(resp)
    }

    /// Forgets a local federated-share pointer. Mirrors `RemoveIncomingShare`.
    pub fn remove_incoming_share(&self, share_id: &str) -> Result<()> {
        let resp = self
            .request(
                Method::DELETE,
                &format!("/drive/federation/folder-shares/{share_id}"),
            )
            .send()?;
        super::check_ok(resp)
    }

    /// The folders below a federated share, when its owner included them.
    pub fn proxy_list_folders(&self, share_id: &str) -> Result<Vec<FolderBelow>> {
        let resp = self
            .request(
                Method::GET,
                &format!("/drive/federation/folder-shares/{share_id}/folders"),
            )
            .send()?;
        super::decode_json(resp)
    }

    /// Lists the files of a federated share, or of `folder` below it.
    pub fn proxy_list_files(&self, share_id: &str, folder: Option<&str>) -> Result<Vec<File>> {
        let resp = self
            .request(Method::GET, &in_share(share_id, "files", folder))
            .send()?;
        super::decode_json(resp)
    }

    /// Uploads an encrypted file through the signed Drive adapter, into the
    /// shared folder or `folder` below it.
    #[allow(clippy::too_many_arguments)]
    pub fn proxy_upload_file(
        &self,
        share_id: &str,
        folder: Option<&str>,
        file_id: &str,
        metadata_envelope: &str,
        file_key_envelope: &str,
        name_hash: &str,
        revision: &crate::transfer::SealedRevision,
    ) -> Result<ProxyUploadResponse> {
        let part = Part::bytes(revision.bytes.clone())
            .file_name("blob")
            .mime_str("application/octet-stream")?;
        let mut form = Form::new()
            .text("fileId", file_id.to_string())
            .text("metadataEnvelope", metadata_envelope.to_string())
            .text("fileKeyEnvelope", file_key_envelope.to_string())
            .text("nameHash", name_hash.to_string())
            // The block format: the revision, its record, and the first
            // metadata revision; the upload commits inline.
            .text("revisionId", revision.content.revision_id.clone())
            .text("metadataRevision", "1")
            .text(
                "revisionContentEnvelope",
                revision.revision_content_envelope.clone(),
            );
        if let Some(folder) = folder {
            form = form.text("folderId", folder.to_string());
        }
        // The content last: the server reads the fields before it.
        let form = form.part("file", part);
        let resp = self
            .request(
                Method::POST,
                &format!("/drive/federation/folder-shares/{share_id}/files"),
            )
            .multipart(form)
            .send()?;
        if resp.status().as_u16() >= 400 {
            return Err(super::api_error(resp));
        }
        Ok(resp.json().unwrap_or_default())
    }
}
