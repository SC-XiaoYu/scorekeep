'use strict';

Component({
  options: { addGlobalClass: true },
  data: {
    visible: false
  },
  methods: {
    open(resolve) {
      if (typeof resolve !== 'function') return;
      this._resolvers = this._resolvers || [];
      this._resolvers.push(resolve);
      this.setData({ visible: true });
    },
    finish(event) {
      const list = this._resolvers || [];
      this._resolvers = [];
      this.setData({ visible: false });
      for (const resolve of list) {
        try {
          resolve({ event, buttonId: event === 'agree' ? 'privacy-agree' : 'privacy-disagree' });
        } catch (e) {
          // ignore
        }
      }
    },
    agree() {
      this.finish('agree');
    },
    disagree() {
      this.finish('disagree');
    },
    openContract() {
      if (wx.openPrivacyContract) wx.openPrivacyContract({});
    },
    noop() {}
  }
});
