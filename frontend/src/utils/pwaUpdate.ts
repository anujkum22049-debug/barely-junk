type UpdateListener = (available: boolean) => void;

let updateAvailable = false;
let pendingApplyUpdate: (() => void | Promise<void>) | null = null;
const listeners = new Set<UpdateListener>();

export function isAppUpdateAvailable(): boolean {
  return updateAvailable;
}

export function notifyAppUpdateAvailable(applyUpdate?: () => void | Promise<void>): void {
  if (applyUpdate) {
    pendingApplyUpdate = applyUpdate;
  }
  if (updateAvailable) return;
  updateAvailable = true;
  listeners.forEach((listener) => listener(true));
}

export function subscribeToAppUpdate(listener: UpdateListener): () => void {
  listeners.add(listener);
  listener(updateAvailable);
  return () => {
    listeners.delete(listener);
  };
}

export async function applyPendingAppUpdate(): Promise<void> {
  try {
    if (pendingApplyUpdate) {
      await pendingApplyUpdate();
    }
  } catch {
    // Fall through to reload even if updateSW fails or the new SW already activated.
  }
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
}
