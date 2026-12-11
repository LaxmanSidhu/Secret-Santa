/* =====================================================================
   SECRET SANTA: CONFIGURATION
   This is the only file you need to edit.
   ===================================================================== */
window.SECRET_SANTA_CONFIG = {

  // 1) Firebase web config (Firebase console → ⚙ Project settings → Your apps)
  firebase: {
    apiKey: 'AIzaSyDCXgCjvmwJajBDl3_50H38HtH0ng0QoeU',
    authDomain: 'secret-santa-b29f4.firebaseapp.com',
    databaseURL: 'https://secret-santa-b29f4-default-rtdb.asia-southeast1.firebasedatabase.app',
    projectId: 'secret-santa-b29f4',
    storageBucket: 'secret-santa-b29f4.firebasestorage.app',
    messagingSenderId: '1030121112928',
    appId: '1:1030121112928:web:fec057fe9ac72a1af9ca05'
  },

  // 2) App settings
  minParticipants: 3,        // people needed before the host can start the draw
  maxParticipants: 100,      // largest room allowed
  maxNameLength: 30,         // characters allowed in a person's name
  maxEventNameLength: 60,    // characters allowed in the event name
  roomExpiryHours: 24        // 1–24. The database rules don't allow more than 24.
};



