export function availableManageViews(value){
 const views=['overview','subscriptions'];
 if(value.cloudTenants?.length||value.cloudUnavailable)views.push('cloud');
 if(value.scope==='email')views.push('security','plans');
 return views;
}
export function accountSummary(value){
 return {access:value.requests.length,activeSubscriptions:value.requests.filter(row=>row.billingStatus==='active'&&row.state==='approved'&&row.billingMode!=='test_mode').length,cloud:value.cloudUnavailable?null:value.cloudTenants?.length??0};
}
export function selectManageView(requested,value){return availableManageViews(value).includes(requested)?requested:'overview';}

export function formatManageDate(value){const date=new Date(value);return value&&Number.isFinite(date.getTime())?new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'long',year:'numeric'}).format(date):'—';}


export function manageSetupStep(row, now = Date.now()) {
  if (row.state !== 'approved' || row.setupAvailable === false) return null;
  const expiry = row.expiresAt ? Date.parse(row.expiresAt) : null;
  if (expiry !== null && Number.isFinite(expiry) && expiry <= now) return {
    label: 'Review recovery options', detail: 'The license term has ended. Check recovery options for the existing server.',
  };
  if (row.replacementReady) return {
    label: 'Set up the replacement', detail: 'The previous binding is retired. Set up a fresh server using the existing license terms.',
  };
  if (row.installationId) return {
    label: 'Get Desktop', detail: 'The license is bound to a server. Use local Server Admin to check its operating status. Select Desktop in the installer, then import the verified connection file from your server to create the first owner or connect a device.',
  };
  if (row.conversion) return {
    label: 'Complete license conversion', detail: 'Activate the license for the installation you selected at checkout.',
  };
  return { label: 'Download installer', detail: 'No server activation recorded. Choose your server’s operating system, then generate a private setup link and paste it into the installer.' };
}


export function manageRecoveryStep(row, now = Date.now()) {
  if (row.setupAvailable !== false || !row.installationId && !row.replacementReady) return null;
  const expires = row.expiresAt ? Date.parse(row.expiresAt) : NaN;
  return {
    label: 'Open the recovery guide',
    detail: Number.isFinite(expires) && expires <= now
      ? 'The license term ended. Check local Server Admin for current access and use the recovery instructions for this installation.'
      : 'Downloads are unavailable for this access record. Check local Server Admin and the recovery steps for your existing installation.',
  };
}
