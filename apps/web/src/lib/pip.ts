/**
 * Document Picture-in-Picture helper.
 *
 * Opens a small, always-on-top window holding the Pager Unit.
 * Feature-detect: if DocumentPictureInPicture is not available, return null.
 *
 * Usage:
 *   const pipWindow = await openPipWindow();
 *   if (pipWindow) {
 *     // Render into pipWindow.document
 *     pipWindow.addEventListener("pagehide", () => { ... });
 *   } else {
 *     // Unsupported browser
 *   }
 */

export interface PipWindow extends Window {
  document: Document;
}

/**
 * Check if Document Picture-in-Picture is supported in this browser.
 */
export function isPipSupported(): boolean {
  return "documentPictureInPicture" in window;
}

/**
 * Open a Document Picture-in-Picture window with the specified dimensions.
 *
 * Returns the PiP window (Document object), or null if unsupported or denied.
 */
export async function openPipWindow(options?: {
  width?: number;
  height?: number;
}): Promise<PipWindow | null> {
  if (!isPipSupported()) {
    return null;
  }

  try {
    const pipWindow = (await (window as any).documentPictureInPicture.requestWindow({
      width: options?.width ?? 360,
      height: options?.height ?? 300,
    })) as PipWindow;
    return pipWindow;
  } catch (err) {
    console.error("Failed to open PiP window:", err);
    return null;
  }
}

/**
 * Close a PiP window.
 *
 * Simply closes the window; the caller must clean up React state via
 * the "pagehide" event listener on the window.
 */
export function closePipWindow(pipWindow: PipWindow): void {
  try {
    pipWindow.close();
  } catch (err) {
    console.error("Failed to close PiP window:", err);
  }
}
