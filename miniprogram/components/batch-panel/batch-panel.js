'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    batch: { type: Object, value: null },
    remainsText: { type: String, value: '00:30' },
    urgent: { type: Boolean, value: false },
    disabled: { type: Boolean, value: false },
    canOperate: { type: Boolean, value: true },
    isInitiator: { type: Boolean, value: false },
    myState: { type: String, value: '' }
  },
  methods: {
    onNoWin() {
      this.triggerEvent('noWin');
    },
    onReinput() {
      this.triggerEvent('reinput');
    },
    onReconcile() {
      this.triggerEvent('reconcile');
    },
    onEdit() {
      this.triggerEvent('edit');
    },
    onWithdraw() {
      this.triggerEvent('withdraw');
    }
  }
});
