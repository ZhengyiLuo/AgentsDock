const { app, safeStorage } = require('electron');
const home = process.env.QA_ROOT + '/home';
app.setPath('userData', process.env.AGENTSDOCK_USER_DATA);
app.setPath('home', home);
require('node:os').homedir = () => home;
require('node:module').syncBuiltinESMExports();
// This isolated profile uses a synthetic, memory-only test credential.
safeStorage.isEncryptionAvailable = () => true;
safeStorage.decryptString = (value) => {
  if (value.toString() !== 'isolated-fixture-token') throw new Error('unexpected credential');
  return process.env.QA_FIXTURE_TOKEN;
};
app.setActivationPolicy('prohibited');
app.setAsDefaultProtocolClient = () => true;
app.on('browser-window-created', (_event, window) => {
  window.show = () => {};
  window.showInactive = () => {};
  window.focus = () => {};
  window.hide();
  window.setSize(1340, 900);
});
app.whenReady().then(() => app.dock?.hide());
require(process.env.QA_COMPILED_MAIN);
