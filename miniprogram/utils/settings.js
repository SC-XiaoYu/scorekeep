'use strict';

const storage = require('./storage');

const SHOW_UNBALANCED = 'show_unbalanced';

function showUnbalanced() {
  return storage.get(SHOW_UNBALANCED, false) === true;
}

function setShowUnbalanced(value) {
  storage.set(SHOW_UNBALANCED, !!value);
}

module.exports = { SHOW_UNBALANCED, showUnbalanced, setShowUnbalanced };
