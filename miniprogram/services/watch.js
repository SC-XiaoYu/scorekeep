/* 4 路 watch（rooms / room_members / records 增量 / batches），失败由 store 降级轮询 */
'use strict';

const db = () => wx.cloud.database();

function safeWatch(collection, onChange, onError) {
  try {
    return collection.watch({ onChange, onError });
  } catch (e) {
    if (onError) onError(e);
    return null;
  }
}

/**
 * @param {string} roomId
 * @param {number} cursorSeq 已拿到的最大 seq
 * @param {object} handlers {onRoom, onMembers, onRecords, onBatches, onError}
 * @returns {{close:Function}}
 */
function watchRoom(roomId, cursorSeq, handlers) {
  const h = handlers || {};
  const database = db();
  const closers = [];

  const roomWatcher = safeWatch(
    database.collection('rooms').doc(roomId),
    (snapshot) => {
      const doc = snapshot && snapshot.docs && snapshot.docs[0];
      if (doc && h.onRoom) h.onRoom(doc);
    },
    (e) => h.onError && h.onError(e)
  );
  if (roomWatcher) closers.push(roomWatcher);

  const memberWatcher = safeWatch(
    database.collection('room_members').where({ roomId }),
    (snapshot) => h.onMembers && h.onMembers(snapshot.docs || []),
    (e) => h.onError && h.onError(e)
  );
  if (memberWatcher) closers.push(memberWatcher);

  const recordWatcher = safeWatch(
    database.collection('records').where({ roomId, seq: database.command.gt(cursorSeq) }),
    (snapshot) => h.onRecords && h.onRecords(snapshot.docs || []),
    (e) => h.onError && h.onError(e)
  );
  if (recordWatcher) closers.push(recordWatcher);

  const batchWatcher = safeWatch(
    database.collection('batches').where({ roomId }),
    (snapshot) => h.onBatches && h.onBatches(snapshot.docs || []),
    (e) => h.onError && h.onError(e)
  );
  if (batchWatcher) closers.push(batchWatcher);

  return {
    close() {
      for (const w of closers) {
        try {
          w.close();
        } catch (e) {
          // ignore
        }
      }
      closers.length = 0;
    }
  };
}

module.exports = { watchRoom };
