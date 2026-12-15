const {contextBridge, ipcRenderer} = require('electron');

async function invoke(channel, input) {
  const result = await ipcRenderer.invoke(channel, input);
  if (result.error) throw Error(result.error);
  return result.value;
}

contextBridge.exposeInMainWorld('desk', {
  read: () => invoke('workspace:read'),
  save: profile => invoke('profile:save', profile),
  previewProxies: options => invoke('proxy:preview', options),
  importProxies: options => invoke('proxy:import', options),
  remove: id => invoke('profile:remove', id),
  open: (id, browser, install, phoneSize) => invoke('profile:open', {id, browser, install, phoneSize}),
  rotateTor: id => invoke('tor:rotate', id),
  openPhoneSize: id => invoke('profile:open', {id, phoneSize:true}),
  test: id => invoke('profile:test', id),
  diagnose: id => invoke('profile:diagnose', id),
  androidDevices: id => invoke('android:devices', id),
  openAndroid: options => invoke('android:open', options),
  androidFrame: id => invoke('android:frame', id),
  androidInput: (id, action) => invoke('android:input', {id, action}),
  stopAndroid: id => invoke('android:stop', id),
  setupAndroid: options => invoke('android:setup', options),
  openAndroidLicense: () => invoke('android:license'),
  sshState: id => invoke('ssh:state', id),
  sshSaveConfig: input => invoke('ssh:config-save', input),
  sshTest: input => invoke('ssh:test', input),
  sshSavePreset: input => invoke('ssh:preset-save', input),
  sshRemovePreset: id => invoke('ssh:preset-remove', id),
  sshOpenShell: input => invoke('ssh:shell-open', input),
  sshWriteShell: (sessionId, data) => invoke('ssh:shell-write', {sessionId, data}),
  sshResizeShell: (sessionId, cols, rows) => invoke('ssh:shell-resize', {sessionId, cols, rows}),
  sshCloseShell: sessionId => invoke('ssh:shell-close', sessionId),
  sshRunPreset: (profileId, presetId) => invoke('ssh:preset-run', {profileId, presetId}),
  sshCancelRun: runId => invoke('ssh:run-cancel', runId),
  onSshShellData: callback => {ipcRenderer.on('ssh:shell-data', (_event, payload) => callback(payload));},
  onSshShellClose: callback => {ipcRenderer.on('ssh:shell-close', (_event, payload) => callback(payload));},
  onSshRunData: callback => {ipcRenderer.on('ssh:run-data', (_event, payload) => callback(payload));},
  onSshRunDone: callback => {ipcRenderer.on('ssh:run-done', (_event, payload) => callback(payload));},
  onAndroidSetup: callback => {ipcRenderer.on('android:setup-progress', (_event, snapshot) => callback(snapshot));},
  onChange: callback => {ipcRenderer.on('profiles:changed', () => callback());},
  onQuitBlocked: callback => {ipcRenderer.on('workspace:quit-blocked', (_event, message) => callback(message));}
});
