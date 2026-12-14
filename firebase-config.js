

export const firebaseConfig={
    apiKey:"AIzaSyBJHkpezQ5YgIEhUjWyJ1WQDUjqJ7-CL3k",
    authDomain:"haven360.firebaseapp.com",
    databaseURL:"https://haven360-default-rtdb.firebaseio.com",
    projectId:"haven360",storageBucket:"haven360.firebasestorage.app",
    messagingSenderId:"872942020640",
    appId:"1:872942020640:web:39b38acc60b05ba2167445"
};


export const DB = {
  // Based on your Firebase screenshot:
  // HAVEN360 → earthquake
  live: "HAVEN360/earthquake",

  // Sensor monitoring uses only the live path above.
};

/* =========================================
   SENSOR FIELD NAMES
========================================= */

export const FIELDS = {
  acceleration: "acceleration",

  // uptimeMs is device uptime, NOT actual date/time.
  // Use timestamp if your ESP32 sends Unix time.
  time: "timestamp",

  vibration: "vibrationLevel",
  status: "status"
};

/* =========================================
   SENSOR SETTINGS
========================================= */

export const SETTINGS = {
  // Your screenshot shows acceleration around 10.11
  // and X/Y/Z values around gravitational acceleration.
  // This suggests the values are in m/s².
  accelUnit: "m/s2",

  // Set this to 1 if SW-420 triggers on HIGH.
  // Change to 0 if your sensor logic is active LOW.
  sw420Active: 1,

  // Initial display thresholds only.
  // Calibrate and test using your actual hardware.
  warnG: 0.10,
  critG: 0.20,

  // Mark sensor offline after this many seconds.
  offlineAfterSec: 10
};
