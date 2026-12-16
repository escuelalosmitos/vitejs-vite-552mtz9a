import React, { useState, useEffect } from 'react';
import { Music, Lock, RefreshCw, UserPlus, Eye, EyeOff } from 'lucide-react'; 

// --- FIREBASE IMPORTS ---
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, deleteUser, signOut, sendPasswordResetEmail } from 'firebase/auth';
import { getFirestore, collection, query, where, getDoc, getDocs, updateDoc, setDoc, doc } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';

// --- MÓDULOS ---
import TeacherPortal from './components/TeacherPortal.jsx';
import StudentPortal from './components/StudentPortal.jsx';
import AdminPortal from './components/AdminPortal.jsx'; 
import HeartachePractice from './components/HeartachePractice.jsx';
import { closeFollowupFileSession, learningFollowupEnabled } from './components/learningFollowupClient.js';

// --- CONFIGURACIÓN DE FIREBASE ---
const firebaseConfig = {
  apiKey: "AIzaSyAtVRPZ-nprU-JyahuAhmMjXiqaKzO-0kM",
  authDomain: "escuela-musica-app.firebaseapp.com",
  projectId: "escuela-musica-app",
  storageBucket: "escuela-musica-app.firebasestorage.app",
  messagingSenderId: "303855837130",
  appId: "1:303855837130:web:c662eefe0cc718bde37933"
};

const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);
const appId = 'default-app-id';
const ADMIN_EMAIL = 'paco@escuelalosmitos.com';
const APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbz_MEKpKnv-L1g0e1khYf45nXCQKuUx6ZP3-bYwypTyrYzWadR4yzDd4ambExbQquvo/exec';

const getTodayLocalString = () => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const formatDateSpanish = (dateString) => {
  if (!dateString) return '';
  return String(dateString).split('-').reverse().join('/');
};

const getFutureAccessBlockMessage = (classStartDate) => (
  `Tu plaza está reservada. Podrás activar y usar tu Área del Alumno a partir del ${formatDateSpanish(classStartDate)}.`
);

const getPendingStartAccessBlockMessage = () => (
  'Tu plaza está registrada en un grupo en formación, pero todavía no tiene fecha de inicio. Te avisaremos cuando el grupo esté confirmado y puedas activar tu Área del Alumno.'
);

const hasStudentPortalEntitlement = (studentData = {}) => {
  const status = String(studentData.globalStatus || 'activo').toLowerCase();
  const hasClasses = Array.isArray(studentData.classes) && studentData.classes.length > 0;
  const hasUsableClasses = hasClasses && studentData.pendingStartOnly !== true;
  const hasExtraService = studentData.hasMitobox === true || studentData.hasMitoverso === true || studentData.hasGymusik === true;
  return status !== 'baja' && (hasUsableClasses || hasExtraService);
};

const getStudentDocumentPriority = (studentDocument, authenticatedUser) => {
  const data = studentDocument.data();
  const status = String(data.globalStatus || 'activo').toLowerCase();
  const hasClasses = Array.isArray(data.classes) && data.classes.length > 0;
  const hasExtraService = data.hasMitobox === true || data.hasMitoverso === true || data.hasGymusik === true;
  return [
    data.authUid === authenticatedUser.uid ? 1 : 0,
    status !== 'baja' ? 1 : 0,
    hasStudentPortalEntitlement(data) ? 1 : 0,
    hasClasses ? 1 : 0,
    hasExtraService ? 1 : 0,
    Date.parse(data.updatedAt || data.classMembershipSyncedAt || 0) || 0
  ];
};

const chooseStudentDocument = (documents = [], authenticatedUser) => [...documents].sort((left, right) => {
  const leftPriority = getStudentDocumentPriority(left, authenticatedUser);
  const rightPriority = getStudentDocumentPriority(right, authenticatedUser);
  for (let index = 0; index < leftPriority.length; index += 1) {
    if (leftPriority[index] !== rightPriority[index]) return rightPriority[index] - leftPriority[index];
  }
  return String(left.id).localeCompare(String(right.id));
})[0] || null;

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [accessRole, setAccessRole] = useState(null);
  const [staffProfile, setStaffProfile] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false); 
  
  // ESTADOS DE AUTENTICACIÓN Y ERRORES
  const [isLoginMode, setIsLoginMode] = useState(true); 
  const [authError, setAuthError] = useState(''); 
  const [authSuccess, setAuthSuccess] = useState(''); 
  
  // ESTADO PARA EL ENTRADA/SALIDA DEL ADMIN
  const [viewMode, setViewMode] = useState('admin'); // 'admin' o 'teacher'

  useEffect(() => {
    let disposed = false;

    const unsubscribe = onAuthStateChanged(auth, async (authenticatedUser) => {
      if (disposed) return;
      setUser(authenticatedUser);
      setAccessRole(null);
      setStaffProfile(null);

      if (!authenticatedUser) {
        setLoading(false);
        return;
      }

      setLoading(true);
      const authenticatedEmail = String(authenticatedUser.email || '').trim().toLowerCase();

      try {
        if (authenticatedEmail === ADMIN_EMAIL) {
          if (!disposed) setAccessRole('admin');
          return;
        }

        if (authenticatedEmail.endsWith('@escuelalosmitos.com')) {
          const staffSnapshot = await getDoc(
            doc(db, 'artifacts', appId, 'staffAccess', authenticatedEmail)
          );
          const staffData = staffSnapshot.exists() ? staffSnapshot.data() : {};
          const isAuthorizedTeacher = staffData.role === 'teacher'
            && String(staffData.email || '').trim().toLowerCase() === authenticatedEmail;
          if (!disposed) {
            setStaffProfile(isAuthorizedTeacher ? staffData : null);
            setAccessRole(isAuthorizedTeacher ? 'teacher' : 'denied');
          }
          return;
        }

        const accessRef = doc(db, 'artifacts', appId, 'access', authenticatedUser.uid);
        const accessSnapshot = await getDoc(accessRef);
        const accessData = accessSnapshot.exists() ? accessSnapshot.data() : {};
        let studentDocument = null;

        if (
          accessData.role === 'student'
          && String(accessData.email || '').trim().toLowerCase() === authenticatedEmail
          && accessData.studentId
        ) {
          const linkedStudent = await getDoc(doc(db, 'artifacts', appId, 'students', accessData.studentId));
          if (
            linkedStudent.exists()
            && String(linkedStudent.data().email || '').trim().toLowerCase() === authenticatedEmail
          ) {
            const linkedData = linkedStudent.data();
            const linkedIsUsable = hasStudentPortalEntitlement(linkedData);
            if (linkedIsUsable) studentDocument = linkedStudent;
          }
        }

        if (!studentDocument) {
          const studentQuery = query(
            collection(db, 'artifacts', appId, 'students'),
            where('email', '==', authenticatedEmail)
          );
          const studentSnapshot = await getDocs(studentQuery);
          studentDocument = chooseStudentDocument(studentSnapshot.docs, authenticatedUser);
        }
        if (disposed) return;

        if (!studentDocument) {
          setAccessRole('denied');
          return;
        }

        const studentData = studentDocument.data();
        if (!hasStudentPortalEntitlement(studentData)) {
          if (studentData.pendingStartOnly === true) setAuthError(getPendingStartAccessBlockMessage());
          setAccessRole('denied');
          return;
        }
        const classStartDate = String(studentData.classStartDate || '').trim();
        const hasExtraService = studentData.hasMitobox === true || studentData.hasMitoverso === true || studentData.hasGymusik === true;
        if (!hasExtraService && classStartDate && classStartDate > getTodayLocalString()) {
          setAuthError(getFutureAccessBlockMessage(classStartDate));
          await signOut(auth);
          return;
        }

        const nowIso = new Date().toISOString();
        await updateDoc(doc(db, 'artifacts', appId, 'students', studentDocument.id), {
          claimed: true,
          authUid: authenticatedUser.uid
        });
        await setDoc(doc(db, 'artifacts', appId, 'access', authenticatedUser.uid), {
          role: 'student',
          studentId: studentDocument.id,
          email: authenticatedEmail,
          portalEnabled: true,
          updatedAt: nowIso,
          ...(studentData.authUid ? {} : { createdAt: nowIso })
        }, { merge: true });

        if (!disposed) setAccessRole('student');
      } catch (error) {
        console.error('No se pudo resolver el acceso del usuario:', error);
        if (!disposed) {
          setAuthError('No se ha podido verificar tu acceso. Reintenta en unos instantes.');
          setAccessRole('denied');
        }
      } finally {
        if (!disposed) setLoading(false);
      }
    });

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  const handleAuth = async (e) => {
    e.preventDefault();
    setAuthError('');
    setAuthSuccess('');
    const cleanEmail = email.toLowerCase().trim();

    try {
      if (isLoginMode) {
        await signInWithEmailAndPassword(auth, cleanEmail, password);
      } else {
        if (cleanEmail === ADMIN_EMAIL || cleanEmail.endsWith('@escuelalosmitos.com')) {
          setAuthError('Las cuentas del equipo se crean desde Administración. Usa “Inicia sesión”.');
          return;
        }

        const credential = await createUserWithEmailAndPassword(auth, cleanEmail, password);
        const studentQuery = query(
          collection(db, 'artifacts', appId, 'students'),
          where('email', '==', cleanEmail)
        );
        const studentSnapshot = await getDocs(studentQuery);

        if (studentSnapshot.empty) {
          await deleteUser(credential.user);
          setAuthError('Acceso denegado: este correo no consta en la base de datos de alumnos.');
          return;
        }

        const studentDocument = chooseStudentDocument(studentSnapshot.docs, credential.user);
        if (studentDocument && hasStudentPortalEntitlement(studentDocument.data())) {
          const nowIso = new Date().toISOString();
          await updateDoc(studentDocument.ref, { claimed: true, authUid: credential.user.uid });
          await setDoc(doc(db, 'artifacts', appId, 'access', credential.user.uid), {
            role: 'student',
            studentId: studentDocument.id,
            email: cleanEmail,
            portalEnabled: true,
            createdAt: nowIso,
            updatedAt: nowIso
          }, { merge: true });
        } else {
          await deleteUser(credential.user);
          setAuthError(studentDocument?.data()?.pendingStartOnly === true
            ? getPendingStartAccessBlockMessage()
            : 'Acceso denegado: este correo no tiene ahora mismo clases ni servicios activos.');
          return;
        }
      }
    } catch (err) {
      if (err.code === 'auth/email-already-in-use') {
        // 👇 FIX UX: Cambiamos al usuario a modo login automáticamente
        setIsLoginMode(true);
        setPassword(''); // Limpiamos la contraseña por si acaso
        setAuthSuccess("¡Ojo! Parece que ya activaste tu cuenta anteriormente. Te hemos pasado a la pantalla de entrada. ¡Pon tu contraseña y listo!");
      } else if (err.code === 'auth/weak-password') {
        setAuthError("La contraseña es poco segura (Mínimo 6 caracteres).");
      } else if (err.code === 'auth/invalid-credential') {
        setAuthError("El email o la contraseña son incorrectos.");
      } else {
        setAuthError("Error de sincronización: " + err.message);
      }
    }
  };

  const handleResetPassword = async () => {
    setAuthError('');
    setAuthSuccess('');
    
    if (!email.trim()) {
      setAuthError('Por favor, escribe tu correo arriba primero para enviarte el enlace.');
      return;
    }

    try {
      await sendPasswordResetEmail(auth, email.trim());
      setAuthSuccess('¡Correo enviado! Revisa tu bandeja de entrada (o spam) para crear una nueva contraseña.');
    } catch (error) {
      if (error.code === 'auth/user-not-found') {
        setAuthError('No existe ninguna cuenta con este correo.');
      } else {
        setAuthError('Error al enviar el correo. Revisa si el email es correcto.');
      }
    }
  };

  const handleLogout = async () => {
    if (learningFollowupEnabled) closeFollowupFileSession().catch(() => {});
    setLoading(true);
    setAccessRole(null);
    setStaffProfile(null);
    setViewMode('admin');
    setPassword('');
    try {
      await signOut(auth);
    } catch (error) {
      console.error('No se pudo cerrar la sesión:', error);
      setAuthError('No se ha podido cerrar la sesión. Reintenta.');
    } finally {
      setUser(null);
      setLoading(false);
    }
  };

  if (loading) return (
    <div className="min-h-screen bg-zinc-50 flex items-center justify-center">
      <RefreshCw className="animate-spin text-black w-10 h-10" />
    </div>
  );

  // --- INTERFAZ DE LOGIN / REGISTRO ---
  if (!user) {
    return (
      <div className="min-h-screen bg-zinc-50 flex items-center justify-center p-4 font-sans text-slate-800">
        <div className="bg-white p-8 rounded-3xl shadow-xl w-full max-w-md text-center border border-zinc-100">
          <div className="flex justify-center mx-auto mb-8">
            <img 
              src="/logo.png" 
              alt="Logo Escuela Los Mitos" 
              className="w-32 h-auto object-contain" 
            />
          </div>
          <h1 className="text-3xl font-black uppercase tracking-tighter mb-1">Los Mitos</h1>
          
          {/* 👇 FIX UX: Color distinto según el modo para que el usuario sepa dónde está */}
          <p className={`text-xs font-bold uppercase tracking-widest mb-8 transition-colors ${isLoginMode ? 'text-zinc-400' : 'text-indigo-500'}`}>
            {isLoginMode ? 'Acceso al portal' : 'Reivindicar cuenta de alumno'}
          </p>
          
          {authError && (
            <div className="mb-4 p-3 bg-red-50 text-red-600 text-sm font-bold rounded-xl border border-red-100 animate-in fade-in">
              {authError}
            </div>
          )}

          {authSuccess && (
            <div className="mb-4 p-3 bg-emerald-50 text-emerald-700 text-sm font-bold rounded-xl border border-emerald-100 animate-in fade-in">
              {authSuccess}
            </div>
          )}

          <form onSubmit={handleAuth} className="space-y-4">
            <input 
              type="email" 
              placeholder="Tu Correo Electrónico" 
              required 
              value={email} 
              onChange={e => setEmail(e.target.value)} 
              className="w-full p-4 bg-zinc-50 border-2 border-zinc-100 rounded-2xl outline-none focus:border-black font-medium transition-colors" 
            />
            
            <div className="relative w-full">
              <input 
                type={showPassword ? "text" : "password"} 
                placeholder={isLoginMode ? "Contraseña" : "Crea tu contraseña (Mínimo 6 letras)"}
                required 
                value={password} 
                onChange={e => setPassword(e.target.value)} 
                className="w-full p-4 pr-12 bg-zinc-50 border-2 border-zinc-100 rounded-2xl outline-none focus:border-black font-medium transition-colors" 
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-4 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-black transition-colors"
                tabIndex="-1"
              >
                {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
              </button>
            </div>

            {/* 👇 FIX UX: Botón de registro con color índigo en lugar de negro para romper el hábito visual */}
            <button type="submit" className={`w-full text-white font-black py-4 rounded-2xl uppercase tracking-widest text-sm mt-4 flex justify-center items-center gap-2 transition-all active:scale-95 shadow-md ${isLoginMode ? 'bg-black hover:bg-zinc-800' : 'bg-indigo-600 hover:bg-indigo-700'}`}>
              {isLoginMode ? <Lock className="w-4 h-4"/> : <UserPlus className="w-4 h-4"/>} 
              {isLoginMode ? 'Entrar al Ecosistema' : 'Activar mi Cuenta'}
            </button>
          </form>

          <div className="mt-8 pt-6 border-t border-zinc-100 space-y-4 flex flex-col items-center">
            <button 
              type="button"
              onClick={() => { setIsLoginMode(!isLoginMode); setAuthError(''); setAuthSuccess(''); }}
              className="text-sm font-bold text-zinc-500 hover:text-black transition-colors"
            >
              {isLoginMode ? '¿Primera vez aquí? Activa tu cuenta' : '¿Ya tienes contraseña? Inicia sesión'}
            </button>
            
            {isLoginMode && (
              <button 
                type="button"
                onClick={handleResetPassword}
                className="text-[10px] font-bold text-blue-500 hover:text-blue-700 transition-colors uppercase tracking-widest"
              >
                ¿Has olvidado tu contraseña?
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (accessRole === 'denied') {
    return (
      <div className="min-h-screen bg-zinc-50 flex items-center justify-center p-4">
        <div className="bg-white border border-zinc-200 rounded-3xl shadow-xl p-8 max-w-md w-full text-center">
          <h1 className="text-2xl font-black uppercase tracking-tight mb-3">Acceso denegado</h1>
          <p className="text-zinc-500 font-medium mb-6">Este correo no tiene un perfil autorizado en la escuela.</p>
          <button onClick={handleLogout} className="w-full bg-black text-white py-4 rounded-2xl font-black uppercase tracking-widest text-xs">Cerrar sesión</button>
        </div>
      </div>
    );
  }

  const isPaco = accessRole === 'admin';
  const isTeacher = accessRole === 'teacher' || accessRole === 'admin';

  const practice = new URLSearchParams(window.location.search);
  if (isPaco && practice.get('practica') === 'heartache') {
    return <HeartachePractice user={user} fileId={practice.get('f') || ''} />;
  }

  if (isPaco && viewMode === 'admin') {
    return (
      <AdminPortal 
        user={user} 
        logout={handleLogout} 
        db={db} 
        storage={storage}
        appId={appId} 
        switchToTeacher={() => setViewMode('teacher')} 
      />
    );
  }

  if (isTeacher) {
    return (
      <TeacherPortal 
        user={user} 
        logout={handleLogout} 
        db={db} 
        auth={auth} 
        appId={appId} 
        ADMIN_EMAIL={ADMIN_EMAIL}
        APPS_SCRIPT_URL={APPS_SCRIPT_URL}
        staffProfile={staffProfile}
        switchToAdmin={() => setViewMode('admin')}
      />
    );
  }

  return <StudentPortal user={user} logout={handleLogout} db={db} storage={storage} appId={appId} />;
}
