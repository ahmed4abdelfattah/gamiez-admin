/**
 * Firebase web config — same project as the Gamiez player site
 * ("village gamez"). These are public identifiers, not secrets.
 * Access control lives in RTDB rules: only gamiez02@gmail.com
 * (verified Google sign-in) is granted admin read/write.
 */
(function (global) {
  'use strict';
  var BASE_CONFIG = {
    apiKey: 'AIzaSyCmCHdx600kKlvWGoiO_ViH1WmOpnpGeVQ',
    authDomain: 'village-gamez.firebaseapp.com',
    databaseURL: 'https://village-gamez-default-rtdb.firebaseio.com',
    projectId: 'village-gamez',
    storageBucket: 'village-gamez.firebasestorage.app',
    messagingSenderId: '586376350167',
    appId: '1:586376350167:web:929edb64277effb82ea392'
  };
  var override = global.__GAMIEZ_FIREBASE_OVERRIDE__ || {};
  global.GAMIEZ_FIREBASE_CONFIG = Object.assign({}, BASE_CONFIG, override);
})(typeof window !== 'undefined' ? window : globalThis);
