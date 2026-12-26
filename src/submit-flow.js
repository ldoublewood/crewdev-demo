// 单局得分的提交状态机：负责自动提交、昵称为空提示、失败重试，并保证同一局只记录一次。
// 与 DOM 解耦，便于在 Node 中直接测试；页面通过 onUpdate 渲染状态。

const MESSAGES = {
  needNickname: '请先填写昵称，再提交本局成绩',
  submitting: '正在提交成绩…',
  success: '成绩已记录',
  failed: (reason) => `提交失败：${reason}，请点击重试`,
};

export function createSubmitFlow({ submitScore, onUpdate = () => {} }) {
  let state = { phase: 'idle', message: '', canRetry: false };
  let submittedRoundId = null;
  let submitting = false;

  function set(patch) {
    state = { ...state, ...patch };
    onUpdate(state);
    return state;
  }

  function reset() {
    // 开始新一局：清空提示，但保留已完成记录的对局 id，避免同一局被重复提交
    return set({ phase: 'idle', message: '', canRetry: false });
  }

  async function submitResult({ roundId, nickname, score }) {
    const name = typeof nickname === 'string' ? nickname.trim() : '';
    if (submittedRoundId !== null && submittedRoundId === roundId) return state;
    if (submitting) return state;
    if (!name) {
      return set({ phase: 'need-nickname', message: MESSAGES.needNickname, canRetry: true });
    }
    submitting = true;
    set({ phase: 'submitting', message: MESSAGES.submitting, canRetry: false });
    try {
      await submitScore({ gameId: roundId, nickname: name, score });
      submittedRoundId = roundId;
      submitting = false;
      return set({ phase: 'success', message: MESSAGES.success, canRetry: false });
    } catch (error) {
      submitting = false;
      const reason = error && error.message ? error.message : '网络异常';
      return set({ phase: 'error', message: MESSAGES.failed(reason), canRetry: true });
    }
  }

  return {
    submitResult,
    reset,
    getState: () => state,
  };
}
