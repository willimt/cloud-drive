(function (scope) {
  'use strict';

  let nextSessionId = 0;

  function normalizeFilename(value) {
    let name = String(value || '').trim();
    if (!name) throw new Error('请输入文件名');
    if (name === '.' || name === '..' || /[\\/\u0000-\u001f\u007f]/.test(name)) {
      throw new Error('文件名不能包含 /、\\ 或控制字符，也不能是 . 或 ..');
    }
    if (!/\.md$/i.test(name)) name += '.md';
    return name;
  }

  function createSession(directory) {
    nextSessionId += 1;
    return {
      id: nextSessionId,
      directory: String(directory || ''),
      dirty: false,
      saving: false,
    };
  }

  function markDirty(session) {
    if (session && !session.saving) session.dirty = true;
  }

  function beginSave(session) {
    if (!session || session.saving) return null;
    session.saving = true;
    return Object.freeze({ id: session.id, directory: session.directory });
  }

  function isCurrent(session, operation) {
    return !!(session && operation && session.id === operation.id);
  }

  function finishSave(session, operation, success) {
    if (!isCurrent(session, operation)) return false;
    session.saving = false;
    if (success) session.dirty = false;
    return true;
  }

  function closeDecision(session) {
    if (!session) return 'close';
    if (session.saving) return 'blocked';
    return session.dirty ? 'confirm' : 'close';
  }

  scope.CloudDriveMarkdownState = Object.freeze({
    normalizeFilename,
    createSession,
    markDirty,
    beginSave,
    isCurrent,
    finishSave,
    closeDecision,
  });
})(globalThis);
