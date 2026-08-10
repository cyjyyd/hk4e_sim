'use strict';

const CUSTOM_CONFIG = '{"sdkenv":"2","checkdevice":"false","loadPatch":"false","showexception":"false","regionConfig":"pm|fk|add","downloadMode":"0"}';

function defaultLoginData() {
  return {
    account: {
      uid: null,
      name: '',
      email: '',
      mobile: '',
      is_email_verify: '0',
      realname: '',
      identity_card: '',
      token: null,
      safe_mobile: '',
      facebook_name: '',
      twitter_name: '',
      game_center_name: '',
      google_name: '',
      apple_name: '',
      sony_name: '',
      tap_name: '',
      country: 'US',
      reactivate_ticket: '',
      area_code: '**',
      device_grant_ticket: '',
    },
    device_grant_required: false,
    realname_operation: 'NONE',
    realperson_required: false,
    safe_mobile_required: false,
  };
}

function loginSuccess(account, sessionKey) {
  const data = defaultLoginData();
  data.account.uid = account.id;
  data.account.name = '';
  data.account.email = account.email || '';
  data.account.token = sessionKey;
  return { retcode: 0, message: 'OK', data };
}

function loginFailure(message) {
  return { retcode: -201, message, data: defaultLoginData() };
}

function defaultComboData() {
  return {
    account_type: 1,
    heartbeat: false,
    combo_id: null,
    combo_token: null,
    open_id: null,
    data: '{"guest":false}',
    fatigue_remind: null,
  };
}

function comboSuccess(account, comboToken) {
  return {
    retcode: 0,
    message: 'OK',
    data: {
      account_type: 1,
      heartbeat: false,
      combo_id: '157795300',
      combo_token: comboToken,
      open_id: account.id,
      data: '{"guest":false}',
      fatigue_remind: null,
    },
  };
}

function comboFailure(message) {
  return { retcode: -201, message, data: defaultComboData() };
}

const canned = {
  'GET /hk4e_global/mdk/agreement/api/getAgreementInfos':
    '{"retcode":0,"message":"OK","data":{"marketing_agreements":[]}}',
  'ANY /hk4e_global/combo/granter/api/compareProtocolVersion':
    '{"retcode":0,"message":"OK","data":{"modified":true,"protocol":{"id":0,"app_id":4,"language":"en","user_proto":"","priv_proto":"","major":7,"minimum":0,"create_time":"0","teenager_proto":"","third_proto":""}}}',
  'POST /account/risky/api/check':
    '{"retcode":0,"message":"OK","data":{"id":"none","action":"ACTION_NONE","geetest":null}}',
  'GET /combo/box/api/config/sdk/combo':
    '{"retcode":0,"message":"OK","data":{"vals":{"disable_email_bind_skip":"false","email_bind_remind_interval":"7","email_bind_remind":"true"}}}',
  'GET /hk4e_global/combo/granter/api/getConfig':
    '{"retcode":0,"message":"OK","data":{"protocol":true,"qr_enabled":false,"log_level":"INFO","announce_url":"https://webstatic-sea.hoyoverse.com/hk4e/announcement/index.html?sdk_presentation_style=fullscreen\\u0026sdk_screen_transparent=true\\u0026game_biz=hk4e_global\\u0026auth_appid=announcement\\u0026game=hk4e#/","push_alias_type":2,"disable_ysdk_guard":false,"enable_announce_pic_popup":true}}',
  'GET /hk4e_global/mdk/shield/api/loadConfig':
    '{"retcode":0,"message":"OK","data":{"id":6,"game_key":"hk4e_global","client":"PC","identity":"I_IDENTITY","guest":false,"ignore_versions":"","scene":"S_NORMAL","name":"\\u539f\\u795e\\u6d77\\u5916","disable_regist":false,"enable_email_captcha":false,"thirdparty":["fb","tw"],"disable_mmt":false,"server_guest":false,"thirdparty_ignore":{"tw":"","fb":""},"enable_ps_bind_account":false,"thirdparty_login_configs":{"tw":{"token_type":"TK_GAME_TOKEN","game_token_expires_in":604800},"fb":{"token_type":"TK_GAME_TOKEN","game_token_expires_in":604800}}}}',
  'POST /data_abtest_api/config/experiment/list':
    '{"retcode":0,"success":true,"message":"","data":[{"code":1000,"type":2,"config_id":"14","period_id":"6036_99","version":"1","configs":{"cardType":"old"}}]}',
  'ANY /log/sdk/upload': '{"code":0}',
  'ANY /sdk/upload': '{"code":0}',
  'POST /sdk/dataUpload': '{"code":0}',
  'ANY /perf/config/verify': '{"code":0}',
  'POST /crash/dataUpload': '{"code":0}',
  'POST /log': '{"code":0}',
  'GET /common/hk4e_global/announcement/api/getAlertPic':
    '{"retcode":0,"message":"OK","data":{"total":0,"list":[]}}',
  'GET /common/hk4e_global/announcement/api/getAlertAnn':
    '{"retcode":0,"message":"OK","data":{"alert":false,"alert_id":0,"remind":true}}',
  'GET /common/hk4e_global/announcement/api/getAnnList':
    '{"retcode":0,"message":"OK","data":{"total":0,"list":[]}}',
  'GET /common/hk4e_global/announcement/api/getAnnContent':
    '{"retcode":0,"message":"OK","data":{"total":0,"list":[]}}',
  'GET /hk4e_global/mdk/shopwindow/shopwindow/listPriceTier':
    '{"retcode":0,"message":"OK","data":{"suggest_currency":"USD","tiers":[]}}',
  'ANY /hk4e_global/mdk/shopwindow/shopwindow/listPriceTier':
    '{"retcode":0,"message":"OK","data":{"suggest_currency":"USD","tiers":[]}}',
};

module.exports = {
  CUSTOM_CONFIG,
  defaultLoginData,
  loginSuccess,
  loginFailure,
  defaultComboData,
  comboSuccess,
  comboFailure,
  canned,
};
