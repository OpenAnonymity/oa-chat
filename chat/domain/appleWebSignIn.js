// The web Services ID registers only this HTTPS origin. Desktop uses a separate browser relay.
export function appleWebSignInAvailable(location = globalThis.location, desktop = globalThis.window?.electronAPI?.isElectron) {
    return !desktop && location?.origin === 'https://staging.openanonymity.ai';
}
