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

pub struct DriftGuardState {
    path: PathBuf,
    records: Mutex<Vec<DesiredTweakRecord>>,
}

impl DriftGuardState {
    pub fn new(base_dir: PathBuf) -> Self {
        let path = base_dir.join("desired_tweaks.json");
        let legacy_path = base_dir.join("backups").join("desired_tweaks.json");
        let records: Vec<DesiredTweakRecord> = fs::read_to_string(&path)
            .or_else(|_| fs::read_to_string(&legacy_path))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        Self {
            path,
            records: Mutex::new(records),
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
        let _ = fs::remove_dir_all(&dir);
    }
}
