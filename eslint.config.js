import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: [
      'dist/**/*',
      'frontend/dist/**/*',
      'dev-dist/**/*',
      'frontend/dev-dist/**/*',
      'dist-server/**/*',
      'backend/dist-server/**/*',
      'node_modules/**/*',
    ],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
