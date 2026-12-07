import assert from 'node:assert/strict';
import {getQuickJS} from 'quickjs-emscripten';

// Exercise the final standalone filesystem, including the dynamically loaded
// WASM binary. A source-tree test cannot detect missing runtime dependencies.
const vm=(await getQuickJS()).newContext();
try {
  const result=vm.evalCode('((input) => input.value + 1)({value: 1})');
  const value=vm.unwrapResult(result);
  try {assert.equal(vm.dump(value),2);} finally {value.dispose();}
} finally {vm.dispose();}
console.log('Standalone visual runtime ready.');
