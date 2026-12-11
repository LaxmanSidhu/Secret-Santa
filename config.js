/* =====================================================================
   SECRET SANTA: CONFIGURATION
   This is the only file you need to edit.
   ===================================================================== */
window.SECRET_SANTA_CONFIG = {

  // 1) Firebase web config (Firebase console → ⚙ Project settings → Your apps)
  firebase: {
    apiKey: "AIzaSyDzcD8aLZJv2DIc9uErXwn9oSZ7T_31oJk",
    authDomain: "secret-santa-e2b17.firebaseapp.com",
    databaseURL: "https://secret-santa-e2b17-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "secret-santa-e2b17",
    storageBucket: "secret-santa-e2b17.firebasestorage.app",
    messagingSenderId: "60410226297",
    appId: "1:60410226297:web:d274296e37183442ae96a8"
  },

  // 2) App settings
  minParticipants: 3,        // people needed before the host can start the draw
  maxParticipants: 100,      // largest room allowed
  maxNameLength: 30,         // characters allowed in a person's name
  maxEventNameLength: 60,    // characters allowed in the event name
  roomExpiryHours: 24,       // 1–24. The database rules don't allow more than 24.

  // 3) Wishlist settings
  maxWishlistItems: 5,       // most items a person can add (1–8)
  minWishlistItems: 1,       // set to 0 to make the wishlist optional
  maxItemLength: 80          // characters allowed in one product name
};