import test from 'node:test';
import assert from 'node:assert/strict';
import '../static/markdown-state.js';

const markdownState = globalThis.CloudDriveMarkdownState;

test('markdown filenames are validated and receive a case-insensitive md extension', () => {
  assert.equal(markdownState.normalizeFilename('  note  '), 'note.md');
  assert.equal(markdownState.normalizeFilename('README.MD'), 'README.MD');
  assert.throws(() => markdownState.normalizeFilename('folder/note'), /文件名不能包含/);
  assert.throws(() => markdownState.normalizeFilename('..'), /文件名不能包含/);
});

test('dirty markdown sessions require confirmation and cannot close while saving', () => {
  const session = markdownState.createSession('notes/');
  assert.equal(markdownState.closeDecision(session), 'close');
  markdownState.markDirty(session);
  assert.equal(markdownState.closeDecision(session), 'confirm');
  const operation = markdownState.beginSave(session);
  assert.deepEqual(operation.directory, 'notes/');
  assert.equal(markdownState.closeDecision(session), 'blocked');
  markdownState.finishSave(session, operation, false);
  assert.equal(markdownState.closeDecision(session), 'confirm');
});

test('an old markdown save operation cannot mutate a newer editor session', () => {
  const first = markdownState.createSession('first/');
  const oldOperation = markdownState.beginSave(first);
  const second = markdownState.createSession('second/');
  const newOperation = markdownState.beginSave(second);

  assert.equal(markdownState.isCurrent(second, oldOperation), false);
  assert.equal(markdownState.finishSave(second, oldOperation, true), false);
  assert.equal(second.saving, true);
  assert.equal(markdownState.finishSave(second, newOperation, true), true);
  assert.equal(second.saving, false);
  assert.equal(second.dirty, false);
});
