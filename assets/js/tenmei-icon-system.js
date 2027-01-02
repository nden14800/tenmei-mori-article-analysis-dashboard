/* Tenmei Mori dashboard icon system — Lucide 1.96.0 */
(function () {
  'use strict';
  var ICON_MAP=Object.freeze({
  'bi-moon-stars': "moon-star",
  'bi-file-earmark-pdf': "file-text",
  'bi-file-earmark-spreadsheet': "file-spreadsheet",
  'bi-chevron-down': "chevron-down",
  'bi-filetype-csv': "file-spreadsheet",
  'bi-search': "search",
  'bi-arrow-down-up': "arrow-down-up",
  'bi-flower1': "flower-2",
  'bi-bell': "bell",
  'bi-snow2': "snowflake",
  'bi-house-heart': "house",
  'bi-cloud-sun': "cloud-sun",
  'bi-droplet-half': "droplet",
  'bi-calendar3': "calendar-days",
  'bi-link-45deg': "link",
  'bi-flag-fill': "flag",
  'bi-arrow-repeat': "repeat",
  'bi-sun-fill': "sun",
  'bi-shield-shaded': "shield",
  'bi-stars': "sparkles",
  'bi-cloud-rain-fill': "cloud-rain",
  'bi-journal-text': "book-open",
  'bi-droplet-fill': "droplet",
  'bi-coin': "coins",
  'bi-book-half': "book-open",
  'bi-shield-fill': "shield",
  'bi-tree-fill': "tree-pine",
  'bi-heart-fill': "heart",
  'bi-bank': "landmark",
  'bi-signpost-2-fill': "signpost",
  'bi-person-walking': "footprints",
  'bi-cloud-drizzle-fill': "cloud-drizzle",
  'bi-fan': "fan",
  'bi-journal-richtext': "notebook-text",
  'bi-shield-check': "shield-check",
  'bi-question-circle-fill': "circle-question-mark",
  'bi-snow': "snowflake",
  'bi-fire': "flame",
  'bi-flower3': "flower-2",
  'bi-keyboard': "keyboard",
  'bi-trophy-fill': "trophy",
  'bi-question-diamond-fill': "circle-question-mark",
  'bi-calendar-check': "calendar-check",
  'bi-building': "building",
  'bi-patch-question-fill': "circle-question-mark",
  'bi-card-image': "image",
  'bi-mortarboard-fill': "graduation-cap",
  'bi-pencil-square': "square-pen",
  'bi-record-circle': "circle-dot",
  'bi-palette-fill': "palette",
  'bi-calendar-heart': "calendar-heart",
  'bi-dice-5-fill': "dice-5",
  'bi-list-ol': "list-ordered",
  'bi-person-check-fill': "user-check",
  'bi-heart': "heart",
  'bi-sun': "sun",
  'bi-check2': "check",
  'bi-chevron-left': "chevron-left",
  'bi-chevron-right': "chevron-right",
  'bi-sort-up': "arrow-up-wide-narrow",
  'bi-sort-down': "arrow-down-wide-narrow",
  'bi-funnel-fill': "funnel"
});
  var SPRITE_URL=new URL('assets/icons/lucide-sprite.svg',document.baseURI).href;
  var SVG_NS='http://www.w3.org/2000/svg',XLINK_NS='http://www.w3.org/1999/xlink',READY=false;
  function getClass(el){if(!el||!el.classList)return '';for(var i=0;i<el.classList.length;i++){if(Object.prototype.hasOwnProperty.call(ICON_MAP,el.classList[i]))return el.classList[i];}return '';}
  function setIcon(svg,name){var use=svg.querySelector('use');if(!use){use=document.createElementNS(SVG_NS,'use');svg.appendChild(use);}use.setAttribute('href','#tm-icon-'+name);use.setAttributeNS(XLINK_NS,'xlink:href','#tm-icon-'+name);svg.setAttribute('data-tm-icon-name',name);}
  function convert(el){
    if(!READY||!el||el.nodeType!==1)return;
    var key=getClass(el);if(!key)return;var name=ICON_MAP[key];
    if(el.tagName.toLowerCase()==='svg'&&el.getAttribute('data-tm-icon')==='lucide'){if(el.getAttribute('data-tm-icon-name')!==name)setIcon(el,name);return;}
    if(el.tagName.toLowerCase()!=='i')return;
    var svg=document.createElementNS(SVG_NS,'svg');
    Array.prototype.forEach.call(el.attributes,function(a){if(a.name!=='class')svg.setAttribute(a.name,a.value);});
    svg.setAttribute('class',el.className+' tm-icon-svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('width','1em');svg.setAttribute('height','1em');
    svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','2');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');
    svg.setAttribute('focusable','false');svg.setAttribute('data-tm-icon','lucide');setIcon(svg,name);el.replaceWith(svg);
  }
  function refresh(root){if(!root)return;convert(root);if(root.querySelectorAll)root.querySelectorAll('i,svg[data-tm-icon="lucide"]').forEach(convert);}
  function load(){
    return fetch(SPRITE_URL,{credentials:'same-origin'}).then(function(response){if(!response.ok)throw new Error('SVG sprite HTTP '+response.status);return response.text();}).then(function(source){
      var doc=new DOMParser().parseFromString(source,'image/svg+xml');if(doc.querySelector('parsererror'))throw new Error('Invalid SVG sprite');
      var symbols=doc.querySelectorAll('symbol[id^="tm-icon-"]');if(!symbols.length)throw new Error('SVG sprite contains no symbols');if(symbols.length!==52)console.warn('[TenmeiDashboardIcons] Unexpected SVG symbol count: '+symbols.length+' (continuing with available symbols)');
      var root=document.createElementNS(SVG_NS,'svg');root.setAttribute('aria-hidden','true');root.setAttribute('focusable','false');root.setAttribute('width','0');root.setAttribute('height','0');
      root.style.cssText='position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
      Array.prototype.forEach.call(symbols,function(symbol){root.appendChild(document.importNode(symbol,true));});
      document.body.insertBefore(root,document.body.firstChild);READY=true;
    });
  }
  function start(){
    var observer;
    if(window.MutationObserver){observer=new MutationObserver(function(records){records.forEach(function(record){
      if(record.type==='attributes')convert(record.target);
      else record.addedNodes.forEach(function(node){if(node.nodeType===1)refresh(node);});
    });});observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['class']});}
    load().then(function(){refresh(document);}).catch(function(error){console.error('[TenmeiDashboardIcons] Sprite load failed; icons were not converted.',error);document.documentElement.classList.add('tm-icons-failed');});
    window.TenmeiIconSystem=Object.freeze({refresh:refresh,version:'1.96.0',mappedIcons:Object.keys(ICON_MAP).length});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();
