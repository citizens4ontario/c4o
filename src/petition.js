import './style.css';

const form = document.getElementById('petitionForm');
const errorBanner = document.getElementById('formErrorBanner');
const errorText = document.getElementById('formErrorText');

function showFormError(msg, field) {
    errorText.textContent = msg;
    errorBanner.classList.remove('hidden');
    field?.focus();
}

form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorBanner.classList.add('hidden');

    const data = Object.fromEntries(new FormData(form));
    const fullName = data.fullName.trim();
    const email = data.email.trim();
    const city = data.city.trim();
    const zip = data.zip.trim();
    const token = data['cf-turnstile-response'];

    if (!fullName) return showFormError('Please enter your full name.', form.fullName);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showFormError('Please enter a valid email address.', form.email);
    if (!city) return showFormError('Please enter your city of residence.', form.city);
    if (!/^\d{5}$/.test(zip)) return showFormError('Please enter a valid 5-digit zip code.', form.zip);
    if (!token) return showFormError('Please complete the verification check.');

    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
        const res = await fetch('/api/petitions/d4se', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fullName, email, city, zip, token }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
        console.error('Submit failed', err);
        window.turnstile?.reset(); // tokens are single-use
        return showFormError('Something went wrong signing the petition. Please try again in a moment.');
    } finally {
        submitBtn.disabled = false;
    }

    document.getElementById('confirmName').textContent = fullName.split(' ')[0];
    form.classList.add('hidden');
    document.getElementById('confirmationState').classList.remove('hidden');
});
