use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareRequest {
    pub file_name: String,
    pub mime_type: String,
    pub contents: String,
    pub title: String,
    #[serde(default)]
    pub encoding: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareResponse {
    pub shared: bool,
}

#[cfg(target_os = "android")]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApkInstallRequest {
    pub path: String,
}

#[cfg(target_os = "android")]
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ApkInstallResponse {
    pub started: bool,
}
