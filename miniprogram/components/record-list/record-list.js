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
    onToggle() {
      this.triggerEvent('toggleOnlyMine');
    },
    onRevoke(e) {
      this.triggerEvent('revoke', { record: e.currentTarget.dataset.record });
    },
    onRevokeBatch(e) {
      this.triggerEvent('revokeBatch', { batchId: e.currentTarget.dataset.batchid });
    },
    onRespond(e) {
      this.triggerEvent('respond', { record: e.currentTarget.dataset.record });
    },
    onCancel(e) {
      this.triggerEvent('cancelCharge', { record: e.currentTarget.dataset.record });
    },
    onLoadMore() {
      this.triggerEvent('loadMore');
    },
    onRecordTap(e) {
      this.triggerEvent('recordTap', { record: e.currentTarget.dataset.record });
    }
  }
});
