export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'type-enum': [2, 'always', ['add', 'update', 'remove', 'fix', 'improve']],
    'type-case': [2, 'always', 'lowercase'],

    'scope-empty': [2, 'always'],

    'subject-empty': [2, 'never'],

    'subject-full-stop': [2, 'never', '.'],

    'header-max-length': [2, 'always', 72]
  },
  ignores: [(commit) => commit === ''],

  defaultIgnores: true
}
