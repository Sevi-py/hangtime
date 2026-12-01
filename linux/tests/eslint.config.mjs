// Catches undefined names and the like in the extension (GNOME Shell only reports them at runtime).
// Run from the repo root: npx eslint@9 --no-config-lookup -c linux/tests/eslint.config.mjs 'linux/**/*.js'
export default [{
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
        ecmaVersion: 2023,
        sourceType: 'module',
        globals: {
            logError: 'readonly', log: 'readonly', print: 'readonly', console: 'readonly',
            TextEncoder: 'readonly', TextDecoder: 'readonly', Intl: 'readonly',
        },
    },
    rules: {
        'no-undef': 'error',
        'no-unused-vars': ['error', {argsIgnorePattern: '^_'}],
        'no-dupe-keys': 'error',
        'no-unreachable': 'error',
        'no-const-assign': 'error',
    },
}];
