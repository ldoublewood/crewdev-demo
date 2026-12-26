// 单局得分的提交状态机：负责自动提交、昵称为空提示、失败重试，并保证同一局只记录一次。
// 与 DOM 解耦，便于在 Node 中直接测试；页面通过 onUpdate 渲染状态。
//
// 所有状态都按对局（roundId）绑定：新一局开始后，上一局迟到的提交结果既不会覆盖新一局的
// 提示，也不会让新一局被当成“已记录”；重试始终提交失败那一局记下的比分，而不是当前对局的分数。

const MESSAGES = {
  needNickname: '请先填写昵称，再提交本局成绩',
  submitting: '正在提交成绩…',
  success: '成绩已记录',
  failed: (reason) => `提交失败：${reason}，请点击重试`,
};

export function createSubmitFlow({ submitScore, onUpdate = () => {} }) {
  let state = { phase: 'idle', message: '', canRetry: false, roundId: null, stale: false };
  const submittedRoundIds = new Set(); // 已成功记录的对局，避免同一局被重复提交
  // 尚未成功记录的对局载荷（roundId / score 在提交时就已固定），按对局保存，
  // 因此上一局失败后的重试只会补交上一局的成绩，不会碰到新一局
  const pendingPayloads = new Map();
  let currentRoundId = null; // 当前正在进行的对局；新一局开始后为 null
  let inFlightRoundId = null; // 正在提交的对局

  function set(patch) {
    state = { ...state, ...patch };
    onUpdate(state);
    return state;
  }

  function reset() {
    // 开始新一局：清空提示并释放上一局的对局绑定，
    // 上一局仍在途的提交结果会因 roundId 不再是当前对局而被隔离，不影响新一局
    currentRoundId = null;
    inFlightRoundId = null;
    return set({ phase: 'idle', message: '', canRetry: false, roundId: null, stale: false });
  }

  function submitResult({ roundId, nickname, score }) {
    return attempt({ roundId, nickname, score }, { isRetry: false });
  }

  async function attempt({ roundId, nickname, score }, { isRetry }) {
    const name = typeof nickname === 'string' ? nickname.trim() : '';
    if (submittedRoundIds.has(roundId)) return state; // 同一局只记录一次
    if (inFlightRoundId === roundId) return state; // 该局正在提交中，不重复提交
    // 只有新对局的提交才会把对局标记为“当前对局”，补交上一局不会抢走这一身份
    if (!isRetry) currentRoundId = roundId;
    pendingPayloads.set(roundId, { roundId, nickname: name, score });
    if (!name) {
      return set({
        phase: 'need-nickname',
        message: MESSAGES.needNickname,
        canRetry: true,
        roundId,
        stale: roundId !== currentRoundId,
      });
    }
    inFlightRoundId = roundId;
    set({
      phase: 'submitting',
      message: MESSAGES.submitting,
      canRetry: false,
      roundId,
      stale: false,
    });
    try {
      await submitScore({ gameId: roundId, nickname: name, score });
      submittedRoundIds.add(roundId);
      pendingPayloads.delete(roundId);
      if (inFlightRoundId === roundId) inFlightRoundId = null;
      // 上一局迟到的成功会被标记为 stale，页面不会把它当成当前对局的提示
      return set({
        phase: 'success',
        message: MESSAGES.success,
        canRetry: false,
        roundId,
        stale: roundId !== currentRoundId,
      });
    } catch (error) {
      if (inFlightRoundId === roundId) inFlightRoundId = null;
      const reason = error && error.message ? error.message : '网络异常';
      return set({
        phase: 'error',
        message: MESSAGES.failed(reason),
        canRetry: true,
        roundId,
        // 上一局迟到的失败：标记为 stale，页面不会把它摆到新一局面前
        stale: roundId !== currentRoundId,
      });
    }
  }

  // 重试失败的那一局：使用该局记下的 roundId 与比分（同一局内可取用户最新填写的昵称）
  function retry({ nickname } = {}) {
    const roundId = state.roundId;
    const payload = roundId === null ? null : pendingPayloads.get(roundId);
    if (!payload || submittedRoundIds.has(roundId)) return Promise.resolve(state);
    const useFreshNickname = roundId === currentRoundId && typeof nickname === 'string';
    return attempt(
      {
        roundId: payload.roundId,
        nickname: useFreshNickname ? nickname : payload.nickname,
        score: payload.score,
      },
      { isRetry: true },
    );
  }

  return {
    submitResult,
    retry,
    reset,
    getState: () => state,
  };
}
