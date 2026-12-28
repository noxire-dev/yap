// Black or white, before anything is drawn. Without a choice it is the computer's own.
document.documentElement.dataset.look = localStorage.getItem('yap-look') ?? 'system'
