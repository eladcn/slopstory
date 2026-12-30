// The root package is private:true, and @semantic-release/npm only ever runs `npm publish` when the
// package is public (see its lib/publish.js) — `npmPublish: false` says so explicitly as well. The npm
// plugin is here for the version bump that @semantic-release/git commits back to main; that version is
// what the container image is tagged with.
export default {
  branches: ['main'],
  plugins: [
    '@semantic-release/commit-analyzer',
    '@semantic-release/release-notes-generator',
    ['@semantic-release/npm', { npmPublish: false }],
    ['@semantic-release/github', { successComment: false, failComment: false }],
    ['@semantic-release/git', { assets: ['package.json', 'package-lock.json'] }],
  ],
};
