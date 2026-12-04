const keys = [
  'overview','history','logs','configuration','connected','disconnected','connecting','language',
  'scene','day','night','control','active','paused','enable','pause','next','sun','temperature','weather',
  'latest','runs','noRuns','noHistory','noLogs','at','trigger','entity','requested','result','reason',
  'accepted','error','unknown','preview','pending','missing','live','target','closedness','import','download',
  'setup','handover','imported','saved','schedule','scene-change','init','command','in-target','manual-lock',
  'waiting','missing-entity','skipped-bedroom','devicePosition','enabled','disabled','inputs','message',
  'source','level','filter','all','enableConfirm','sceneUnavailable','shading','unshaded','position',
  'evaluated','waiting for quarter hour','night scene - no sun correction','scene -> day','scene -> night',
  'switching scene -> on','switching scene -> off',
  "chooseFile","dropFile","oneFile","largeFile","invalidFile","views","auto",
]
const en = [
  'Overview','Control history','Logs','Configuration','Connected','Disconnected','Connecting…','Language',
  'Scene','Day','Night','Control','Active','Paused','Enable control','Pause control','Next check','Sun','Temperature','Weather',
  'Latest decision','Recent checks','No checks yet.','No control requests yet.','No logs yet.','Time','Trigger','Entity','Request','Result','Reason',
  'Accepted by Home Assistant','Failed','Outcome unknown','Preview','Pending','Unavailable','Live','Target','Blind closedness','Import JSON','Download JSON',
  'Import a JSON configuration to start monitoring your blinds.','Disable the corresponding Node-RED flow before enabling control here. Importing a configuration pauses control.',
  'Configuration imported. Control paused.','Control settings saved.','Schedule','Scene change','Startup','Move requested','At target','Manual lock',
  'Waiting','Missing entity','Bedroom rule','Device position','Enabled','Disabled','Home Assistant inputs','Message',
  'Source','Level','Filter','All','Enable control now? Disable the corresponding Node-RED flow first.','Day/night helper unavailable','Shading','Unshaded','Position',
  'Solar correction evaluated','Waiting for the quarter hour','Night scene · solar correction paused','Day scene applied','Night scene applied',
  'Switching to day','Switching to night',
  "Choose JSON file","Or drop an Automatic Blinds configuration here (.json)","Choose one configuration file.","The file exceeds 256 KB.","Choose a valid JSON configuration file.","Views","Automatic",
]
const pl = [
  'Podgląd','Historia sterowania','Logi','Konfiguracja','Połączono','Brak połączenia','Łączenie…','Język',
  'Scena','Dzień','Noc','Sterowanie','Aktywne','Wstrzymane','Włącz sterowanie','Wstrzymaj sterowanie','Następna ocena','Słońce','Temperatura','Pogoda',
  'Ostatnia decyzja','Ostatnie oceny','Brak ocen.','Brak poleceń sterowania.','Brak logów.','Czas','Wyzwalacz','Encja','Polecenie','Wynik','Powód',
  'Przyjęte przez Home Assistant','Błąd','Wynik nieznany','Podgląd','Oczekuje','Niedostępne','Na żywo','Cel','Stopień zamknięcia','Importuj JSON','Pobierz JSON',
  'Zaimportuj konfigurację JSON, aby monitorować rolety.','Wyłącz odpowiedni flow w Node-RED przed włączeniem sterowania. Import konfiguracji wstrzymuje sterowanie.',
  'Zaimportowano konfigurację. Sterowanie wstrzymane.','Zapisano ustawienia sterowania.','Harmonogram','Zmiana sceny','Uruchomienie','Polecenie ruchu','W pozycji docelowej','Blokada ręczna',
  'Oczekiwanie','Brak encji','Reguła sypialni','Pozycja urządzenia','Włączone','Wyłączone','Wejścia Home Assistant','Wiadomość',
  'Źródło','Poziom','Filtr','Wszystkie','Włączyć sterowanie? Najpierw wyłącz odpowiedni flow w Node-RED.','Encja sceny dzień/noc jest niedostępna','Przesłanianie','Bez przesłaniania','Pozycja',
  'Oceniono korektę słoneczną','Oczekiwanie na pełny kwadrans','Scena noc · korekta słoneczna wstrzymana','Zastosowano scenę dzienną','Zastosowano scenę nocną',
  'Przełączanie na dzień','Przełączanie na noc',
  "Wybierz plik JSON","Lub upuść tutaj konfigurację Automatic Blinds (.json)","Wybierz jeden plik konfiguracji.","Plik przekracza 256 KB.","Wybierz poprawny plik konfiguracji JSON.","Widoki","Automatycznie",
]
const de = [
  'Übersicht','Steuerungsverlauf','Protokolle','Konfiguration','Verbunden','Getrennt','Verbindung wird aufgebaut…','Sprache',
  'Szene','Tag','Nacht','Steuerung','Aktiv','Pausiert','Steuerung aktivieren','Steuerung pausieren','Nächste Prüfung','Sonne','Temperatur','Wetter',
  'Letzte Entscheidung','Letzte Prüfungen','Noch keine Prüfungen.','Noch keine Steuerbefehle.','Noch keine Protokolle.','Zeit','Auslöser','Entität','Befehl','Ergebnis','Grund',
  'Von Home Assistant angenommen','Fehlgeschlagen','Unbekannter Ausgang','Vorschau','Ausstehend','Nicht verfügbar','Aktuell','Ziel','Schließgrad','JSON importieren','JSON herunterladen',
  'Importiere eine JSON-Konfiguration, um deine Rollos zu überwachen.','Deaktiviere den entsprechenden Node-RED-Flow, bevor du die Steuerung aktivierst. Der Import pausiert die Steuerung.',
  'Konfiguration importiert. Steuerung pausiert.','Steuerungseinstellungen gespeichert.','Zeitplan','Szenenwechsel','Start','Fahrbefehl','Am Ziel','Manuelle Sperre',
  'Wartet','Entität fehlt','Schlafzimmerregel','Geräteposition','Aktiviert','Deaktiviert','Home-Assistant-Eingänge','Nachricht',
  'Quelle','Stufe','Filter','Alle','Steuerung aktivieren? Deaktiviere zuerst den entsprechenden Node-RED-Flow.','Tag-/Nacht-Helfer nicht verfügbar','Beschattung','Keine Beschattung','Position',
  'Sonnenkorrektur geprüft','Wartet auf die Viertelstunde','Nachtszene · Sonnenkorrektur pausiert','Tagszene angewendet','Nachtszene angewendet',
  'Wechsel zur Tagszene','Wechsel zur Nachtszene',
  "JSON-Datei auswählen","Oder lege hier eine Automatic-Blinds-Konfiguration ab (.json)","Wähle eine Konfigurationsdatei aus.","Die Datei ist größer als 256 KB.","Wähle eine gültige JSON-Konfigurationsdatei aus.","Ansichten","Automatisch",
]
export const translations = Object.fromEntries(Object.entries({en,pl,de}).map(([language,values]) => [
  language,Object.fromEntries(keys.map((key,index) => [key,values[index]])),
]))


export function resolveLanguage(preference, homeAssistantLanguage) {
  if (Object.hasOwn(translations,preference)) return preference
  const code = typeof homeAssistantLanguage === 'string'
    ? homeAssistantLanguage.toLowerCase().split(/[-_]/)[0]
    : ''
  return Object.hasOwn(translations,code) ? code : 'en'
}
