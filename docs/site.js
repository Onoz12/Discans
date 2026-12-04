(function () {
  'use strict'

  var API = 'https://api.github.com/repos/Onoz12/Discans/releases/latest'
  var DOWNLOAD_PREFIX = 'https://github.com/Onoz12/Discans/releases/download/'

  function setText(selector, value) {
    var nodes = document.querySelectorAll(selector)
    for (var i = 0; i < nodes.length; i += 1) nodes[i].textContent = value
  }

  fetch(API, { headers: { Accept: 'application/vnd.github+json' } })
    .then(function (response) {
      if (!response.ok) throw new Error('release lookup failed')
      return response.json()
    })
    .then(function (release) {
      var assets = release.assets || []
      var installer = null
      for (var i = 0; i < assets.length; i += 1) {
        if (/^Discans-Setup-[0-9A-Za-z.\-]+\.exe$/.test(assets[i].name)) {
          installer = assets[i]
          break
        }
      }
      if (!installer || String(installer.browser_download_url).indexOf(DOWNLOAD_PREFIX) !== 0) return

      var links = document.querySelectorAll('[data-download]')
      for (var j = 0; j < links.length; j += 1) links[j].href = installer.browser_download_url

      var version = String(release.tag_name || '').replace(/^v/, '')
      var megabytes = Math.round(installer.size / 1048576)
      var published = new Date(release.published_at)
      var date = isNaN(published.getTime())
        ? ''
        : ', released ' +
          published.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })

      if (/^[0-9A-Za-z.\-]+$/.test(version) && megabytes > 0) {
        setText('[data-facts]', 'Version ' + version + ', ' + megabytes + ' MB' + date + '. Windows 10 and 11, 64-bit. Free download.')
      }
      setText('[data-installer]', installer.name)
    })
    .catch(function () {
      /* The static link to the latest release keeps working without the API. */
    })
})()
