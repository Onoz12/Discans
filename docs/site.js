(function () {
  'use strict'

  var API = 'https://api.github.com/repos/Onoz12/Discans/releases/latest'
  var DOWNLOAD_PREFIX = 'https://github.com/Onoz12/Discans/releases/download/'
  var RELEASE_PREFIX = 'https://github.com/Onoz12/Discans/releases/'
  var SUPPORTED = ['en', 'tr', 'de', 'fr', 'es', 'ru']
  var DISMISS_KEY = 'discans:site-lang-dismissed'
  var CHOICE_KEY = 'discans:site-lang'

  var MESSAGES = {
    en: {
      locale: 'en-US',
      releasedPrefix: ', released ',
      facts: function (version, mb, date) {
        return 'Version ' + version + ', ' + mb + ' MB' + date + '. Windows 10 and 11, 64-bit. Free and open source (MIT License).'
      },
      sizeMb: function (mb) { return mb + ' MB' },
      copy: 'Copy',
      copied: 'Copied',
      copyFailed: 'Copy failed',
      bannerText: 'This page is also available in English.',
      bannerGo: 'Switch to English'
    },
    tr: {
      locale: 'tr-TR',
      releasedPrefix: ', yayınlanma: ',
      facts: function (version, mb, date) {
        return 'Sürüm ' + version + ', ' + mb + ' MB' + date + '. Windows 10 ve 11, 64-bit. Ücretsiz ve açık kaynak (MIT Lisansı).'
      },
      sizeMb: function (mb) { return mb + ' MB' },
      copy: 'Kopyala',
      copied: 'Kopyalandı',
      copyFailed: 'Kopyalanamadı',
      bannerText: 'Bu sayfanın Türkçe sürümü mevcut.',
      bannerGo: 'Türkçeye geç'
    },
    de: {
      locale: 'de-DE',
      releasedPrefix: ', veröffentlicht am ',
      facts: function (version, mb, date) {
        return 'Version ' + version + ', ' + mb + ' MB' + date + '. Windows 10 und 11, 64-Bit. Kostenlos und Open Source (MIT-Lizenz).'
      },
      sizeMb: function (mb) { return mb + ' MB' },
      copy: 'Kopieren',
      copied: 'Kopiert',
      copyFailed: 'Fehler',
      bannerText: 'Diese Seite ist auch auf Deutsch verfügbar.',
      bannerGo: 'Zu Deutsch wechseln'
    },
    fr: {
      locale: 'fr-FR',
      releasedPrefix: ', publié le ',
      facts: function (version, mb, date) {
        return 'Version ' + version + ', ' + mb + ' Mo' + date + '. Windows 10 et 11, 64 bits. Gratuit et open source (licence MIT).'
      },
      sizeMb: function (mb) { return mb + ' Mo' },
      copy: 'Copier',
      copied: 'Copié',
      copyFailed: 'Échec',
      bannerText: 'Cette page est aussi disponible en français.',
      bannerGo: 'Passer en français'
    },
    es: {
      locale: 'es-ES',
      releasedPrefix: ', publicado el ',
      facts: function (version, mb, date) {
        return 'Versión ' + version + ', ' + mb + ' MB' + date + '. Windows 10 y 11, 64 bits. Gratis y de código abierto (licencia MIT).'
      },
      sizeMb: function (mb) { return mb + ' MB' },
      copy: 'Copiar',
      copied: 'Copiado',
      copyFailed: 'Error',
      bannerText: 'Esta página también está disponible en español.',
      bannerGo: 'Cambiar a español'
    },
    ru: {
      locale: 'ru-RU',
      releasedPrefix: ', дата выпуска: ',
      facts: function (version, mb, date) {
        return 'Версия ' + version + ', ' + mb + ' МБ' + date + '. Windows 10 и 11, 64-бит. Бесплатно, с открытым исходным кодом (лицензия MIT).'
      },
      sizeMb: function (mb) { return mb + ' МБ' },
      copy: 'Копировать',
      copied: 'Скопировано',
      copyFailed: 'Ошибка',
      bannerText: 'Эта страница также доступна на русском языке.',
      bannerGo: 'Перейти на русский'
    }
  }

  var lang = String(document.documentElement.lang || 'en').toLowerCase().slice(0, 2)
  var msg = MESSAGES[lang] || MESSAGES.en

  function setText(selector, value) {
    var nodes = document.querySelectorAll(selector)
    for (var i = 0; i < nodes.length; i += 1) nodes[i].textContent = value
  }

  function storageGet(key) {
    try {
      return window.localStorage ? window.localStorage.getItem(key) : null
    } catch (e) {
      return null
    }
  }

  function storageSet(key, value) {
    try {
      if (window.localStorage) window.localStorage.setItem(key, value)
    } catch (e) {
      /* Storage may be unavailable in restricted contexts. */
    }
  }

  function copyText(text, done) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(
        function () { done(true) },
        function () { fallbackCopy(text, done) }
      )
      return
    }
    fallbackCopy(text, done)
  }

  function fallbackCopy(text, done) {
    try {
      var area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      var ok = document.execCommand('copy')
      document.body.removeChild(area)
      done(Boolean(ok))
    } catch (e) {
      done(false)
    }
  }

  /* Language dropdown */
  var langMenu = document.querySelector('[data-lang-menu]')
  var langTrigger = document.querySelector('[data-lang-trigger]')
  var langList = document.querySelector('[data-lang-list]')

  function setMenuOpen(open) {
    if (!langTrigger || !langList) return
    langTrigger.setAttribute('aria-expanded', open ? 'true' : 'false')
    langList.hidden = !open
  }

  if (langMenu && langTrigger && langList) {
    var options = langList.querySelectorAll('a')

    langTrigger.addEventListener('click', function () {
      var isOpen = langTrigger.getAttribute('aria-expanded') === 'true'
      setMenuOpen(!isOpen)
      if (!isOpen && options.length > 0) options[0].focus()
    })

    langTrigger.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        setMenuOpen(true)
        if (options.length > 0) options[0].focus()
      }
    })

    langList.addEventListener('keydown', function (event) {
      var index = Array.prototype.indexOf.call(options, document.activeElement)
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuOpen(false)
        langTrigger.focus()
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        options[(index + 1) % options.length].focus()
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        options[(index - 1 + options.length) % options.length].focus()
      } else if (event.key === 'Home') {
        event.preventDefault()
        options[0].focus()
      } else if (event.key === 'End') {
        event.preventDefault()
        options[options.length - 1].focus()
      }
    })

    for (var o = 0; o < options.length; o += 1) {
      options[o].addEventListener('click', function (ev) {
        var chosen = ev.currentTarget.getAttribute('lang')
        if (chosen) storageSet(CHOICE_KEY, chosen)
      })
    }

    document.addEventListener('click', function (event) {
      if (!langMenu.contains(event.target)) setMenuOpen(false)
    })

    document.addEventListener('focusin', function (event) {
      if (!langMenu.contains(event.target)) setMenuOpen(false)
    })
  }

  /* Language suggestion banner */
  var banner = document.querySelector('[data-lang-banner]')
  if (banner && !storageGet(DISMISS_KEY) && !storageGet(CHOICE_KEY)) {
    var browserLangs = navigator.languages && navigator.languages.length
      ? navigator.languages
      : [navigator.language || '']
    var suggested = null
    for (var b = 0; b < browserLangs.length; b += 1) {
      var code = String(browserLangs[b] || '').toLowerCase().slice(0, 2)
      if (SUPPORTED.indexOf(code) !== -1) {
        suggested = code
        break
      }
    }
    if (suggested && suggested !== lang && MESSAGES[suggested]) {
      var targetMsg = MESSAGES[suggested]
      var bannerText = banner.querySelector('[data-lang-banner-text]')
      var bannerGo = banner.querySelector('[data-lang-banner-go]')
      var bannerDismiss = banner.querySelector('[data-lang-banner-dismiss]')
      var isRoot = lang === 'en'
      var targetHref = isRoot ? (suggested === 'en' ? './' : suggested + '/') : (suggested === 'en' ? '../' : '../' + suggested + '/')
      if (bannerText) bannerText.textContent = targetMsg.bannerText
      if (bannerGo) {
        bannerGo.textContent = targetMsg.bannerGo
        bannerGo.href = targetHref
        bannerGo.setAttribute('hreflang', suggested)
        bannerGo.setAttribute('lang', suggested)
        bannerGo.addEventListener('click', function () {
          storageSet(CHOICE_KEY, suggested)
        })
      }
      if (bannerDismiss) {
        bannerDismiss.addEventListener('click', function () {
          banner.hidden = true
          storageSet(DISMISS_KEY, '1')
        })
      }
      banner.hidden = false
    }
  }

  /* Download dialog */
  var dialog = document.getElementById('download-dialog')
  var lastTrigger = null

  if (dialog && typeof dialog.showModal === 'function') {
    var triggers = document.querySelectorAll('[data-download]')
    for (var t = 0; t < triggers.length; t += 1) {
      triggers[t].addEventListener('click', function (event) {
        event.preventDefault()
        lastTrigger = event.currentTarget
        dialog.showModal()
      })
    }

    var closeBtn = dialog.querySelector('[data-dialog-close]')
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        dialog.close()
      })
    }

    dialog.addEventListener('click', function (event) {
      if (event.target === dialog) dialog.close()
    })

    dialog.addEventListener('close', function () {
      if (lastTrigger && typeof lastTrigger.focus === 'function') lastTrigger.focus()
    })
  }

  /* Latest release metadata */
  fetch(API, { headers: { Accept: 'application/vnd.github+json' } })
    .then(function (response) {
      if (!response.ok) throw new Error('release lookup failed')
      return response.json()
    })
    .then(function (release) {
      if (release.html_url && String(release.html_url).indexOf(RELEASE_PREFIX) === 0) {
        var noteLinks = document.querySelectorAll('[data-release-notes]')
        for (var k = 0; k < noteLinks.length; k += 1) noteLinks[k].href = release.html_url
      }

      var assets = release.assets || []
      var installer = null
      for (var i = 0; i < assets.length; i += 1) {
        if (/^Discans-Setup-[0-9A-Za-z.\-]+\.exe$/.test(assets[i].name)) {
          installer = assets[i]
          break
        }
      }
      if (!installer || String(installer.browser_download_url).indexOf(DOWNLOAD_PREFIX) !== 0) return

      var links = document.querySelectorAll('[data-download], [data-dialog-download]')
      for (var j = 0; j < links.length; j += 1) links[j].href = installer.browser_download_url

      var version = String(release.tag_name || '').replace(/^v/, '')
      var megabytes = Math.round(installer.size / 1048576)
      var published = new Date(release.published_at)
      var date = isNaN(published.getTime())
        ? ''
        : msg.releasedPrefix +
          published
            .toLocaleDateString(msg.locale, { year: 'numeric', month: 'short', day: 'numeric' })
            .replace(/\.$/, '')

      if (/^[0-9A-Za-z.\-]+$/.test(version)) {
        setText('[data-dialog-version]', version)
      }
      if (megabytes > 0) {
        setText('[data-dialog-size]', msg.sizeMb(megabytes))
      }
      if (/^[0-9A-Za-z.\-]+$/.test(version) && megabytes > 0) {
        setText('[data-facts]', msg.facts(version, megabytes, date))
      }
      setText('[data-installer]', installer.name)

      var digestMatch = /^sha256:([0-9a-f]{64})$/i.exec(String(installer.digest || '').trim())
      if (digestMatch) {
        var hash = digestMatch[1].toLowerCase()
        setText('[data-sha256]', hash)
        var wrap = document.querySelector('[data-sha256-wrap]')
        if (wrap) wrap.hidden = false
        var copyBtn = document.querySelector('[data-copy-sha256]')
        if (copyBtn) {
          copyBtn.textContent = msg.copy
          copyBtn.addEventListener('click', function () {
            copyText(hash, function (ok) {
              copyBtn.textContent = ok ? msg.copied : msg.copyFailed
              window.setTimeout(function () {
                copyBtn.textContent = msg.copy
              }, 2000)
            })
          })
        }
      }
    })
    .catch(function () {
      /* The static links to the latest release keep working without the API. */
    })
})()
