type SettingsOpener = () => void;

let opener: SettingsOpener | null = null;

/**
 * The plugin client context exposes `openSettings(id)`, but composer pill and popover props only
 * carry `openScreen` (which navigates to plugin surfaces registered with `addScreen`). Capture the
 * context opener from `contribute` so the quick-settings button can open the real plugin settings
 * screen registered with `addSettingsScreen`.
 */
export function installSettingsOpener(openSettings: SettingsOpener): () => void {
  opener = openSettings;
  return () => {
    if (opener === openSettings) opener = null;
  };
}

export function openAutoCompactSettings(): boolean {
  if (!opener) return false;
  opener();
  return true;
}
