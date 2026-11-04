// Legacy lint plugins call minimatch as a function. Delegate matching to the
// patched upstream implementation while preserving that CommonJS entry point.
const modern = require('minimatch-modern');
function legacy(api) {
  const match = (...args) => (typeof api === "function" ? api : api.minimatch)(...args);
  Object.assign(match, api);
  // eslint-plugin-import only consumes makeRe(...).test(path). Keep that
  // interface using the patched matcher instead of rebuilding a glob regex.
  match.makeRe = (pattern, options) => ({ test: value => match(value, pattern, options) });
  match.defaults = options => legacy(api.defaults(options));
  return match;
}
module.exports = legacy(modern);
