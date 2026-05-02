import { initializeApp } from "firebase/app";
import { getAnalytics } from "firebase/analytics";
import { getAuth, signInAnonymously, onAuthStateChanged } from "firebase/auth";
import { getFirestore, doc, setDoc, getDoc } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyCGJTj_F8GsI3mER3OnOzVziNFAAcKzcQg",
  authDomain: "isp-tester.firebaseapp.com",
  projectId: "isp-tester",
  storageBucket: "isp-tester.firebasestorage.app",
  messagingSenderId: "110385203550",
  appId: "1:110385203550:web:e3b6f658ee48efcbbe27cf",
  measurementId: "G-R11TYS1CG3"
};

const app = initializeApp(firebaseConfig);
let analytics;
if (typeof window !== 'undefined') {
  analytics = getAnalytics(app);
}
const auth = getAuth(app);
const db = getFirestore(app);

export const appId = 'isp-tester';

export { app, analytics, auth, db, signInAnonymously, onAuthStateChanged, doc, setDoc, getDoc };
