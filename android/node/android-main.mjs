// Starts server.js inside the Android app. In the app, Node shares its process with Android,
// so a crash or process.exit() would close the whole app. Instead, log it and stay up so the app can show the log.
const say = (...a) => console.error('[tnesh]', ...a);
const block = name => code => { say(`${name}(${code}) blocked; the app stays open.`, new Error().stack.split('\n').slice(2, 6).join('\n')); };
process.exit = block('process.exit');
process.reallyExit = block('process.reallyExit');
process.abort = block('process.abort');
process.on('uncaughtException', e => say('uncaught exception:', e?.stack || e));
process.on('unhandledRejection', e => say('unhandled rejection:', e?.stack || e));
say(`node ${process.version} on ${process.platform}/${process.arch}`);
setInterval(() => {}, 1 << 30); // keep Node running even if the server never starts
try {
  await import('./server.js');
} catch (e) {
  say('server.js failed to load:', e?.stack || e);
}
