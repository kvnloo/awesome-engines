// Compatibility entry point: the UI imports from here; implementation lives in src/hermes/.
export { connectHermes, bridgeUrls, CLIENT_INFO, PROTOCOL_VERSION } from './src/hermes/client.mjs';
export { buildContext } from './src/hermes/context.mjs';
