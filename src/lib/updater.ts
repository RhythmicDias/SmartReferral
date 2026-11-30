import { invoke } from "@tauri-apps/api/core";
import { openUrl as openBrowser } from "@tauri-apps/plugin-opener";

export interface UpdateCheckResult {
  available: boolean;
  current_version: string;
  latest_version: string;
  release_notes: string | null;
  html_url: string;
  asset_name: string | null;
  asset_url: string | null;
}

export async function checkAndPromptUpdate(options: {
  silentIfCurrent: boolean;
  onStatus?: (msg: string, isError?: boolean) => void;
}): Promise<string | null> {
  try {
    const info = await invoke<UpdateCheckResult>("check_for_update");

    if (!info.available) {
      if (!options.silentIfCurrent) {
        return `Up to date (v${info.current_version}).`;
      }
      return null;
    }

    const actionLabel = info.asset_url
      ? `Download & install (${info.asset_name}) now?`
      : "Open GitHub release page to download?";

    const notesSnippet = info.release_notes
      ? `\n\nRelease notes:\n${info.release_notes.slice(0, 280)}${
          info.release_notes.length > 280 ? "..." : ""
        }`
      : "";

    const confirmed = window.confirm(
      `SmartReferral ${info.latest_version} is available! (Current: v${info.current_version})${notesSnippet}\n\n${actionLabel}`
    );

    if (!confirmed) {
      return `Update ${info.latest_version} available.`;
    }

    if (info.asset_url && info.asset_name) {
      options.onStatus?.(`Downloading update ${info.asset_name}...`, false);
      await invoke<string>("download_and_install_update", {
        assetUrl: info.asset_url,
        assetName: info.asset_name,
      });
      const doneMsg = `Installer (${info.asset_name}) downloaded and launched.`;
      options.onStatus?.(doneMsg, false);
      return doneMsg;
    }

    await openBrowser(info.html_url);
    return `Opened release page for ${info.latest_version}.`;
  } catch (err: any) {
    if (!options.silentIfCurrent) {
      throw new Error(String(err));
    }
    return null;
  }
}
