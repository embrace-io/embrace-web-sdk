export const TEMPLATE_APP_VERSION = 'EmbIOAppVersionX.X.X';
export const SDK_VERSION = '2.33.0';
// Replaced at build time by the `define` option in tsdown.config.ts, and in tests by web-test-runner.config.js
declare const __EMBRACE_SDK_LOADED_FROM_CDN__: boolean;
export const IS_SDK_LOADED_FROM_CDN: boolean = __EMBRACE_SDK_LOADED_FROM_CDN__;
export const EMBRACE_SERVICE_NAME = 'embrace-web-sdk';
// NATIVE_FRAMEWORK is the representation Embrace BE uses to differentiate between
// sdks. It is an enum, so we send a number here
export const NATIVE_FRAMEWORK = 1;
export const EMBRACE_APP_INSTANCE_ID_STORAGE_KEY = 'embrace_app_instance_id';
