// 約350個のデータを一度に送ると、git は名前の似た別のファイルと差分を取り、保存容量が大きく増える。
// path-walk は同じパスの前の版と差分を取る。送る中身は変わらない。古い git はこの設定を無視する。
// 測定：analysis/repo-size-20261223（14回の保存で送った量 302MB → 85MB）。
const PUSH_CONFIG = Object.freeze(['-c', 'pack.usePathWalk=true']);
const withPushConfig = args => args[0] === 'push' ? [...PUSH_CONFIG, ...args] : args;
module.exports = { PUSH_CONFIG, withPushConfig };
