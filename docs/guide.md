# How to Run the Project

Setup for Windows with PowerShell. The system has two parts: the **app** (`vazy-app/`) and the **backend** (`backend/`). Rides only progress while both are running.

## Prerequisites

- Git and Node.js 22.18 or later
- Android Studio with an emulator
- JDK 17, with `JAVA_HOME` pointing to it
- Access to a Firebase project

## 1. Clone the repository

```powershell
git clone https://github.com/fcl2002/Autonomous-Taxi.git
cd Autonomous-Taxi
```

## 2. Configure the environment

Neither the `.env` files nor the service account key may be committed.

Create `vazy-app/.env` with the values from **Firebase console**:

```ini
EXPO_PUBLIC_FIREBASE_API_KEY=
EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN=
EXPO_PUBLIC_FIREBASE_PROJECT_ID=
EXPO_PUBLIC_FIREBASE_APP_ID=
```

Create a **new private key** and save the file as `backend/service-account.json`. Then create `backend/.env`:

```ini
GOOGLE_APPLICATION_CREDENTIALS=./service-account.json
SIMULATE_VEHICLE=1
```

`SIMULATE_VEHICLE=1` uses a simulated vehicle. To connect the real one, see the [vehicle link guide](../specs/012-vehicle-link/quickstart.md).

## 3. Start the backend

```powershell
cd backend
npm install
npm start
```

It is ready when it prints `vazy-backend: 9 stops, vehicle link: simulator`. Keep this terminal open, and run only one backend at a time per Firebase project, across the whole team.

## 4. Start the app

Start the emulator or connect the phone. Then, in a second terminal, from the repository root:

```powershell
cd vazy-app
npm install
npx expo run:android
```

This builds the app, installs it, and starts the development server. The first build takes several minutes.

After that, `npx expo start` is enough. Run `npx expo run:android` again only when native dependencies change.
