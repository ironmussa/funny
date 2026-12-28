// Preloaded into the device engine's daemon, which refuses iOS off a Mac.
Object.defineProperty(process, 'platform', { value: 'darwin' });
require('os').platform = () => 'darwin';
