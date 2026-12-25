/**
 * zOffset 探针引擎构建（独立产物 `dist-zoffset-probe/bundle.js`）。
 * 不影响正常 `npm run build`（正常入口 src/index.ts 不引用探针）。
 *
 * 用法：npx webpack --progress --color --config webpack.zoffset-probe.js
 */
const path = require('path');
const common = require('./webpack.common.js');

module.exports = (env) => {
  const base = common(env);
  const plugins = (base.plugins || []).filter(
    (p) => !(p && p.constructor && p.constructor.name === 'CopyPlugin')
  );
  return {
    ...base,
    mode: 'production',
    devtool: 'source-map',
    entry: './src/zOffsetProbe.ts',
    output: {
      path: path.resolve(__dirname, 'dist-zoffset-probe'),
      filename: 'bundle.js',
      clean: true,
    },
    plugins,
  };
};
