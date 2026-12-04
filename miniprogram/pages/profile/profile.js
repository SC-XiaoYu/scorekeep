'use strict';

const session = require('../../services/session');
const theme = require('../../services/theme');
const format = require('../../utils/format');
const toast = require('../../utils/toast');
const privacy = require('../../services/privacy');

Page({
  data: {
    theme: 'light',
    nickName: '',
    avatarFileID: '',
    avatarColor: '#1E8A63',
    avatarText: '微',
    nickCount: 0,
    canSave: false,
    saving: false
  },

  onLoad() {
    const u = session.user() || { nickName: '微信用户', avatarFileID: null };
    this.setData({
      theme: theme.get(),
      nickName: u.nickName || '',
      avatarFileID: u.avatarFileID || '',
      avatarColor: format.avatarColor(u.openid || u.nickName),
      avatarText: format.avatarText(u.nickName),
      nickCount: Array.from(u.nickName || '').length,
      canSave: !!u.nickName
    });
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
    // 选择头像属于隐私接口，进入页面先完成隐私授权（已同意则直接通过）
    privacy.ensure().catch(() => {});
  },

  onUnload() {
    if (this.offTheme) this.offTheme();
  },

  onAvatarTap() {
    privacy.ensure().then((ok) => {
      if (!ok) toast.show('请先同意隐私保护指引，或在公众平台补充头像授权');
    });
  },

  onChooseAvatar(e) {
    const tempPath = e.detail && e.detail.avatarUrl;
    if (!tempPath) return;
    this.setData({ avatarFileID: tempPath, avatarText: '…' });
    this.uploadAvatar(tempPath);
  },

  async uploadAvatar(tempPath) {
    try {
      const u = session.user() || {};
      const cloudPath = `avatars/${(u.openid || 'u').slice(0, 12)}_${Date.now()}.png`;
      const res = await wx.cloud.uploadFile({ cloudPath, filePath: tempPath });
      this.setData({ avatarFileID: res.fileID });
    } catch (e) {
      toast.show('头像上传失败，请重试');
    }
  },

  onNickInput(e) {
    const v = String(e.detail.value || '').slice(0, 16);
    this.setData({
      nickName: v,
      nickCount: Array.from(v).length,
      canSave: v.trim().length > 0
    });
  },

  async save() {
    if (!this.data.canSave || this.data.saving) return;
    const nick = this.data.nickName.trim();
    if (Array.from(nick).length > 16) {
      toast.show('昵称最多 16 个字符');
      return;
    }
    this.setData({ saving: true });
    try {
      const patch = { nickName: nick };
      if (this.data.avatarFileID && this.data.avatarFileID.indexOf('cloud://') === 0) {
        patch.avatarFileID = this.data.avatarFileID;
      }
      const user = await session.updateProfile(patch);
      this.setData({
        avatarColor: format.avatarColor(user.openid || user.nickName),
        avatarText: format.avatarText(user.nickName),
        saving: false
      });
      toast.success('个人资料已保存');
      setTimeout(() => wx.navigateBack(), 600);
    } catch (e) {
      this.setData({ saving: false });
      toast.error(e);
    }
  },

  cancel() {
    wx.navigateBack();
  },

  onBack() {
    wx.navigateBack();
  }
});
