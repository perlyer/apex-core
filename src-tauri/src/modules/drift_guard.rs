use crate::modules::power_plan::{read_active_power_ac_index, write_active_power_ac_index};
use crate::modules::safety_vault::{
    lock_or_recover, read_registry_value_raw, write_json_atomic, RegistryHive, RegistryValueData,
    SafetyVault,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DesiredTweakKind {
    Registry {
        hive: RegistryHive,
        subkey: String,
        value_name: String,
        expected: RegistryValueData,
    },
    PowerAc {
        subgroup_guid: String,
        setting_guid: String,
        expected_index: u32,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesiredTweakRecord {
    pub id: String,
    pub category: String,
    pub label_en: String,
    pub label_ru: String,
    pub reboot_required: bool,
    pub kind: DesiredTweakKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriftedTweakItem {
    pub id: String,
    pub category: String,
    pub label_en: String,
    pub label_ru: String,
    pub expected_summary: String,
    pub actual_summary: String,
    pub reboot_required: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriftReapplyResult {
    pub dry_run: bool,
    pub reapplied_count: usize,
    pub failed_count: usize,
    pub reboot_required: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct GpuDriverBaseline {
    gpu_name: String,
    driver_version: String,
}

pub struct DriftGuardState {
    path: PathBuf,
    gpu_driver_path: PathBuf,
    records: Mutex<Vec<DesiredTweakRecord>>,
    gpu_baseline: Mutex<Option<GpuDriverBaseline>>,
    pending_gpu_driver_alert: Mutex<Option<(String, String, String)>>, // (gpu_name, prev_ver, new_ver)
}

impl DriftGuardState {
    pub fn new(base_dir: PathBuf) -> Self {
        let path = base_dir.join("desired_tweaks.json");
        let gpu_driver_path = base_dir.join("gpu_driver_state.json");
        let legacy_path = base_dir.join("backups").join("desired_tweaks.json");
        let records: Vec<DesiredTweakRecord> = fs::read_to_string(&path)
            .or_else(|_| fs::read_to_string(&legacy_path))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let gpu_baseline: Option<GpuDriverBaseline> = fs::read_to_string(&gpu_driver_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok());
        Self {
            path,
            gpu_driver_path,
            records: Mutex::new(records),
            gpu_baseline: Mutex::new(gpu_baseline),
            pending_gpu_driver_alert: Mutex::new(None),
        }
    }

    /// Detects GPU driver updates (which often reset MSI/IRQ settings and wipe the driver shader cache).
    pub fn sync_gpu_driver_version(&self, gpu_name: &str, current_version: &str) -> bool {
        let cur = current_version.trim();
        if cur.is_empty() {
            return false;
        }
        let mut base_guard = lock_or_recover(&self.gpu_baseline);
        match base_guard.as_ref() {
            None => {
                let b = GpuDriverBaseline {
                    gpu_name: gpu_name.to_string(),
                    driver_version: cur.to_string(),
                };
                if let Ok(json) = serde_json::to_string_pretty(&b) {
                    let _ = write_json_atomic(&self.gpu_driver_path, json.as_bytes());
                }
                *base_guard = Some(b);
                false
            }
            Some(prev) if prev.driver_version != cur => {
                *lock_or_recover(&self.pending_gpu_driver_alert) = Some((
                    gpu_name.to_string(),
                    prev.driver_version.clone(),
                    cur.to_string(),
                ));
                true
            }
            Some(_) => false,
        }
    }

    fn acknowledge_gpu_driver_update(&self) {
        let alert = lock_or_recover(&self.pending_gpu_driver_alert).take();
        if let Some((gpu_name, _, new_ver)) = alert {
            let b = GpuDriverBaseline {
                gpu_name,
                driver_version: new_ver,
            };
            if let Ok(json) = serde_json::to_string_pretty(&b) {
                let _ = write_json_atomic(&self.gpu_driver_path, json.as_bytes());
            }
            *lock_or_recover(&self.gpu_baseline) = Some(b);
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_registry(
        &self,
        id: &str,
        category: &str,
        label_en: &str,
        label_ru: &str,
        hive: RegistryHive,
        subkey: &str,
        value_name: &str,
        expected: RegistryValueData,
        reboot_required: bool,
    ) {
        self.upsert(DesiredTweakRecord {
            id: id.to_string(),
            category: category.to_string(),
            label_en: label_en.to_string(),
            label_ru: label_ru.to_string(),
            reboot_required,
            kind: DesiredTweakKind::Registry {
                hive,
                subkey: subkey.to_string(),
                value_name: value_name.to_string(),
                expected,
            },
        });
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_power_ac(
        &self,
        id: &str,
        category: &str,
        label_en: &str,
        label_ru: &str,
        subgroup_guid: &str,
        setting_guid: &str,
        expected_index: u32,
    ) {
        self.upsert(DesiredTweakRecord {
            id: id.to_string(),
            category: category.to_string(),
            label_en: label_en.to_string(),
            label_ru: label_ru.to_string(),
            reboot_required: false,
            kind: DesiredTweakKind::PowerAc {
                subgroup_guid: subgroup_guid.to_string(),
                setting_guid: setting_guid.to_string(),
                expected_index,
            },
        });
    }

    fn upsert(&self, record: DesiredTweakRecord) {
        let mut guard = lock_or_recover(&self.records);
        if let Some(slot) = guard.iter_mut().find(|r| r.id == record.id) {
            *slot = record;
        } else {
            guard.push(record);
        }
        self.save_locked(&guard);
    }

    pub fn dismiss(&self, id: Option<&str>) {
        if id.is_none() || id == Some("gpu_driver_updated") {
            self.acknowledge_gpu_driver_update();
            if id == Some("gpu_driver_updated") {
                return;
            }
        }
        let mut guard = lock_or_recover(&self.records);
        match id {
            Some(target) => guard.retain(|r| r.id != target),
            None => guard.clear(),
        }
        self.save_locked(&guard);
    }

    pub fn clear_all(&self) {
        self.dismiss(None);
    }

    pub fn count(&self) -> usize {
        lock_or_recover(&self.records).len()
    }

    fn save_locked(&self, records: &[DesiredTweakRecord]) {
        if let Ok(json) = serde_json::to_string_pretty(records) {
            let _ = write_json_atomic(&self.path, json.as_bytes());
        }
    }

    pub fn detect_drift(&self) -> Vec<DriftedTweakItem> {
        let snapshot = lock_or_recover(&self.records).clone();
        let mut drifted = Vec::new();

        if let Some((gpu_name, prev_ver, new_ver)) =
            lock_or_recover(&self.pending_gpu_driver_alert).clone()
        {
            drifted.push(DriftedTweakItem {
                id: "gpu_driver_updated".to_string(),
                category: "gpu_driver".to_string(),
                label_en: format!(
                    "GPU Driver Updated ({gpu_name}) — check MSI/IRQ & expect temporary shader cache rebuild"
                ),
                label_ru: format!(
                    "Обновлён драйвер GPU ({gpu_name}) — проверьте MSI/IRQ; кэш шейдеров пересоберётся заново"
                ),
                expected_summary: prev_ver,
                actual_summary: new_ver,
                reboot_required: false,
            });
        }

        for rec in snapshot {
            match &rec.kind {
                DesiredTweakKind::Registry {
                    hive,
                    subkey,
                    value_name,
                    expected,
                } => {
                    let actual_opt = read_registry_value_raw(*hive, subkey, value_name)
                        .ok()
                        .flatten();
                    let matches = actual_opt
                        .as_ref()
                        .is_some_and(|a| reg_values_eq(a, expected));
                    if !matches {
                        drifted.push(DriftedTweakItem {
                            id: rec.id,
                            category: rec.category,
                            label_en: rec.label_en,
                            label_ru: rec.label_ru,
                            expected_summary: expected.display_summary(),
                            actual_summary: actual_opt
                                .map(|v| v.display_summary())
                                .unwrap_or_else(|| "<missing>".to_string()),
                            reboot_required: rec.reboot_required,
                        });
                    }
                }
                DesiredTweakKind::PowerAc {
                    subgroup_guid,
                    setting_guid,
                    expected_index,
                } => {
                    let actual = read_active_power_ac_index(subgroup_guid, setting_guid);
                    if actual != Some(*expected_index) {
                        drifted.push(DriftedTweakItem {
                            id: rec.id,
                            category: rec.category,
                            label_en: rec.label_en,
                            label_ru: rec.label_ru,
                            expected_summary: format!("AC={expected_index}"),
                            actual_summary: actual
                                .map(|v| format!("AC={v}"))
                                .unwrap_or_else(|| "<unset>".to_string()),
                            reboot_required: false,
                        });
                    }
                }
            }
        }

        drifted
    }

    pub fn reapply_all(&self, safety: &SafetyVault, is_en: bool) -> DriftReapplyResult {
        let drifted = self.detect_drift();
        if drifted.is_empty() {
            return DriftReapplyResult {
                dry_run: safety.is_dry_run(),
                reapplied_count: 0,
                failed_count: 0,
                reboot_required: false,
                message: if is_en {
                    "All tracked optimizations are already active.".to_string()
                } else {
                    "Все отслеживаемые оптимизации уже активны.".to_string()
                },
            };
        }

        let drifted_ids: std::collections::HashSet<&str> =
            drifted.iter().map(|d| d.id.as_str()).collect();
        let snapshot = lock_or_recover(&self.records).clone();
        let dry_run = safety.is_dry_run();
        let mut reapplied = 0usize;
        let mut failed = 0usize;
        let mut needs_reboot = false;

        for rec in snapshot {
            if !drifted_ids.contains(rec.id.as_str()) {
                continue;
            }
            let res = match &rec.kind {
                DesiredTweakKind::Registry {
                    hive,
                    subkey,
                    value_name,
                    expected,
                } => safety
                    .write_registry_guarded(
                        &rec.category,
                        &format!("Drift Re-apply: {}", rec.label_en),
                        *hive,
                        subkey,
                        value_name,
                        expected.clone(),
                        &rec.label_en,
                    )
                    .map(|_| ()),
                DesiredTweakKind::PowerAc {
                    subgroup_guid,
                    setting_guid,
                    expected_index,
                } => write_active_power_ac_index(
                    subgroup_guid,
                    setting_guid,
                    *expected_index,
                    safety,
                    &rec.label_en,
                ),
            };
            match res {
                Ok(()) => {
                    reapplied += 1;
                    if !dry_run && rec.reboot_required {
                        needs_reboot = true;
                    }
                }
                Err(_) => {
                    failed += 1;
                }
            }
        }

        if !dry_run {
            self.acknowledge_gpu_driver_update();
        }
        let msg = if dry_run {
            if is_en {
                format!("[Dry-Run] Would re-apply {reapplied} drifted optimization(s).")
            } else {
                format!("[Dry-Run] Вернул бы {reapplied} сброшенных оптимизаций.")
            }
        } else if is_en {
            format!("Re-applied {reapplied} optimization(s) ({failed} failed).")
        } else {
            format!("Восстановлено оптимизаций: {reapplied} (ошибок: {failed}).")
        };

        DriftReapplyResult {
            dry_run,
            reapplied_count: reapplied,
            failed_count: failed,
            reboot_required: needs_reboot,
            message: msg,
        }
    }
}

fn reg_values_eq(a: &RegistryValueData, b: &RegistryValueData) -> bool {
    match (a, b) {
        (RegistryValueData::Dword(x), RegistryValueData::Dword(y)) => x == y,
        (RegistryValueData::Qword(x), RegistryValueData::Qword(y)) => x == y,
        (RegistryValueData::String(x), RegistryValueData::String(y)) => x == y,
        (RegistryValueData::Binary(x), RegistryValueData::Binary(y)) => x == y,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upsert_deduplicates_and_dismiss_clears() {
        let dir = std::env::temp_dir().join(format!("apexcore_drift_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let state = DriftGuardState::new(dir.clone());
        state.record_registry(
            "hags",
            "gpu",
            "HAGS",
            "HAGS",
            RegistryHive::Hklm,
            "SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers",
            "HwSchMode",
            RegistryValueData::Dword(2),
            true,
        );
        state.record_registry(
            "hags",
            "gpu",
            "HAGS",
            "HAGS",
            RegistryHive::Hklm,
            "SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers",
            "HwSchMode",
            RegistryValueData::Dword(1),
            true,
        );
        assert_eq!(state.count(), 1);
        state.record_power_ac("usb_suspend", "power", "USB", "USB", "sub", "set", 0);
        assert_eq!(state.count(), 2);
        state.dismiss(Some("hags"));
        assert_eq!(state.count(), 1);
        state.clear_all();
        assert_eq!(state.count(), 0);
        // GPU driver update detection
        assert!(!state.sync_gpu_driver_version("RTX 4060 Ti", "32.0.15.6094"));
        assert!(state.sync_gpu_driver_version("RTX 4060 Ti", "32.0.15.7216"));
        let drifted = state.detect_drift();
        assert_eq!(drifted.len(), 1);
        assert_eq!(drifted[0].id, "gpu_driver_updated");
        state.dismiss(Some("gpu_driver_updated"));
        assert!(state.detect_drift().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
