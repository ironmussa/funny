// The functions of @funny/native-git that are ported to Blood, same signatures.
const { call } = require('./native-git-blood.node');

const ask = async (op, cwd, ...args) =>
  JSON.parse(await call(JSON.stringify({ op, cwd, args: args.map(String) })));

module.exports = {
  getCurrentBranch: (cwd) => ask('getCurrentBranch', cwd),
  listBranches: (cwd) => ask('listBranches', cwd),
  listBranchesDetailed: (cwd) => ask('listBranchesDetailed', cwd),
  getDefaultBranch: (cwd) => ask('getDefaultBranch', cwd),
  getLog: (cwd, limit) => ask('getLog', cwd, limit ?? 20),
  getCommitBody: (cwd, hash) => ask('getCommitBody', cwd, hash),
  isAncestor: (cwd, ancestor, descendant) => ask('isAncestor', cwd, ancestor, descendant),
  getUnpulledHashes: (cwd) => ask('getUnpulledHashes', cwd),
  getCommitFiles: (cwd, hash) => ask('getCommitFiles', cwd, hash),
  getUncommittedStats: (cwd) => ask('getUncommittedStats', cwd),
};
