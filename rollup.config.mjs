import { readFileSync } from 'node:fs';
import { babel } from '@rollup/plugin-babel';
import terser from '@rollup/plugin-terser';

const { name } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

const isProduction = process.env.NODE_ENV === 'production';

const destBase = `dist/${name}`;
const destExtension = `${isProduction ? '.min' : ''}.js`;

export default {
  input: 'src/index.js',
  output: [
    { file: `${destBase}${destExtension}`, format: 'cjs' },
    { file: `${destBase}.es${destExtension}`, format: 'es' },
    { file: `${destBase}.umd${destExtension}`, format: 'umd', name },
    { file: `${destBase}.amd${destExtension}`, format: 'amd', name },
    { file: `${destBase}.browser${destExtension}`, format: 'iife', name },
  ],
  plugins: [babel({ babelHelpers: 'bundled' }), isProduction && terser()].filter(Boolean),
};
