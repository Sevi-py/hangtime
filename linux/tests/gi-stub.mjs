// `node --import ./linux/tests/gi-stub.mjs …`: lets Node load the extension's pure modules by stubbing gi:// imports.
import {register} from 'node:module';

register('./gi-stub-hooks.mjs', import.meta.url);
