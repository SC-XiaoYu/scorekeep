'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    groups: { type: Array, value: [] },
    onlyMine: { type: Boolean, value: false },
    total: { type: Number, value: 0 },
    hasMore: { type: Boolean, value: false },
    emptyDesc: { type: String, value: '还没有记账记录，点击下方开始记账' }
  },
  methods: {
    /** record-item 通过 triggerEvent detail 传 record；批次行用原生 data-record（审查报告 P0-8） */
    recordOf(e) {
      if (e && e.detail && e.detail.record) return e.detail.record;
      if (e && e.currentTarget && e.currentTarget.dataset) return e.currentTarget.dataset.record || null;
      return null;
    },
    onToggle() {
      this.triggerEvent('toggleOnlyMine');
    },
    onRevoke(e) {
      const record = this.recordOf(e);
      if (record) this.triggerEvent('revoke', { record });
    },
    onBatchTap(e) {
      const batchId = e.currentTarget.dataset.batchid;
      if (batchId) this.triggerEvent('batchTap', { batchId });
    },

    onRevokeBatch(e) {
      const batchId = e.currentTarget.dataset.batchid;
      if (batchId) this.triggerEvent('revokeBatch', { batchId });
    },
    onRespond(e) {
      const record = this.recordOf(e);
      if (record) this.triggerEvent('respond', { record });
    },
    onCancel(e) {
      const record = this.recordOf(e);
      if (record) this.triggerEvent('cancelCharge', { record });
    },
    onLoadMore() {
      this.triggerEvent('loadMore');
    },
    onRecordTap(e) {
      const record = this.recordOf(e);
      if (record) this.triggerEvent('recordTap', { record });
    }
  }
});
