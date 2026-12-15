// A separate redirect keeps requests to the museum on the static asset path.
export default {
  fetch(request) {
    const target = new URL(request.url);
    target.protocol = 'https:';
    target.host = 'atrium.earth';
    target.port = '';
    return Response.redirect(target.href, 301);
  }
};
