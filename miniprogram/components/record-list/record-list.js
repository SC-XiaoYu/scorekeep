'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    groups: {
      type: Array,
      value: [],
      /** R2：批次展开态按 batchId 记忆（store 每次刷新都会重建 groups，故不直接改 item）；初始值由 collapsed 驱动 */
      observer(list) {
        const next = Object.assign({}, this.data.openMap);
        let changed = false;
        for (const g of list || []) {
          if (!g || g.type !== 'batch' || !g.batchId) continue;
          if (next[g.batchId] === undefined) {
            next[g.batchId] = !g.collapsed;
            changed = true;
          }
        }
        if (changed) this.setData({ openMap: next });
      }
    },
    onlyMine: { type: Boolean, value: false },
    /** 换房/重进时复位批次展开态，避免上一房间的 openMap 残留（与 init 清快照同口径） */
    roomId: {
      type: String,
      value: '',
      observer() {
        this.setData({ openMap: {} });
      }
    },
    total: { type: Number, value: 0 },
    hasMore: { type: Boolean, value: false },
    emptyDesc: { type: String, value: '还没有记账记录，点击下方开始记账' }
  },
  data: {
    // 批次展开态：{ [batchId]: true }；默认收起（与 store 的 collapsed=true 同口径）
    openMap: {}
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
    /** R2：批次组头展开 / 收起（收起态只渲染组头行） */
    onToggleGroup(e) {
      const batchId = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.batchid) || '';
      if (!batchId) return;
      const next = Object.assign({}, this.data.openMap);
      next[batchId] = !next[batchId];
      this.setData({ openMap: next });
      this.triggerEvent('toggleGroup', { batchId, open: next[batchId] });
    },
    onRevoke(e) {
      const record = this.recordOf(e);
      if (record) this.triggerEvent('revoke', { record });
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
