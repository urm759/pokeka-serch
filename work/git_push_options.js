// 約350個のデータを一度に送ると、git は名前の似た別のファイルと差分を取り、保存容量が大きく増える。
// path-walk は同じパスの前の版と差分を取る。送る中身は変わらない。古い git はこの設定を無視する。
// 測定：analysis/repo-size-20261223（14回の保存で送った量 302MB → 85MB）。
const PUSH_CONFIG = Object.freeze(['-c', 'pack.usePathWalk=true']);
const withPushConfig = args => args[0] === 'push' ? [...PUSH_CONFIG, ...args] : args;
// push --progress の表示から、本当に送った量と差分の数を読む。送り方が効いたかを本番の記録で確かめるため。
const sentSize = stderr => {
  const text = String(stderr || ''), size = text.match(/Writing objects: 100% \(\d+\/\d+\), ([\d.]+ (?:bytes|[KMG]iB))/), total = text.match(/Total (\d+) \(delta (\d+)\)/);
  return size && total ? { size: size[1], objects: +total[1], deltas: +total[2] } : null;
};
// 進み具合の行は記録に残さない（拒否などの大事な行だけを残す）。
const withoutProgress = stderr => String(stderr || '').split(/\r\n|\r|\n/)
  .filter(line => !/^(?:remote: )?(?:Enumerating|Counting|Compressing|Writing|Resolving) (?:objects|deltas)|^Delta compression using|^Total \d+ \(delta/.test(line)).join('\n');
module.exports = { PUSH_CONFIG, withPushConfig, sentSize, withoutProgress };
