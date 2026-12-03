const { contextBridge, ipcRenderer } = require('electron');

/**
 * A packaged renderer runs at a `file://` origin, so it cannot fetch a local
 * model endpoint: the request is cross-origin and a JSON POST needs a preflight
 * most model servers do not answer. The main process has no such restriction,
 * so model calls are relayed through it — otherwise the ensemble works in the
 * dev server and not in the app anyone actually opens.
 */
contextBridge.exposeInMainWorld('nodeDriverDesktop', {
  platform: process.platform,
  modelFetch: (options) => ipcRenderer.invoke('model:request', options),
  modelBaseUrl: () => ipcRenderer.invoke('model:base-url'),
  // CLI-backed members: the renderer names one, the main process owns the binary.
  listCliMembers: () => ipcRenderer.invoke('member:list'),
  cliMemberStatus: (id) => ipcRenderer.invoke('member:status', id),
  askCliMember: (options) => ipcRenderer.invoke('member:ask', options),
  // Presence members: observable surfaces that are not callable.
  listPresenceMembers: () => ipcRenderer.invoke('presence:list'),
  // Workspaces: the only places a member may change code.
  listWorkspaces: () => ipcRenderer.invoke('work:list'),
  runWork: (options) => ipcRenderer.invoke('work:run', options),
  workChanges: (workspaceId) => ipcRenderer.invoke('work:changes', workspaceId),
  verifyWork: (workspaceId) => ipcRenderer.invoke('work:verify', workspaceId),
  // The image member: a local diffusion backend.
  imageStatus: () => ipcRenderer.invoke('image:status'),
  generateImage: (options) => ipcRenderer.invoke('image:generate', options),
  // What the subscription account actually offers.
  accountModels: () => ipcRenderer.invoke('account:models'),
  // The outline, persisted on disk.
  readOutline: () => ipcRenderer.invoke('outline:read'),
  writeOutline: (snapshot) => ipcRenderer.invoke('outline:write', snapshot),
  outlinePath: () => ipcRenderer.invoke('outline:path'),
  // Fires when the outline file changes underneath us.
  onOutlineChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on('outline:changed', handler);
    return () => ipcRenderer.removeListener('outline:changed', handler);
  },
});

window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.classList.add('electron');
  document.documentElement.classList.add(`platform-${process.platform}`);
});
