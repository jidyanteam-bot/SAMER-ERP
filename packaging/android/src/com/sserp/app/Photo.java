package com.sserp.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;

/** Lends the camera app one private file to write a photo to, so no camera or storage permission is needed. */
public class Photo extends ContentProvider {
  static final Uri URI = Uri.parse("content://com.sserp.app.photo/photo.jpg");
  static File file(Context c) { return new File(c.getCacheDir(), "photo.jpg"); }

  @Override public boolean onCreate() { return true; }
  @Override public String getType(Uri uri) { return "image/jpeg"; }
  @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
    if (!URI.equals(uri)) throw new FileNotFoundException();
    return ParcelFileDescriptor.open(file(getContext()), ParcelFileDescriptor.parseMode(mode));
  }
  @Override public Cursor query(Uri uri, String[] columns, String where, String[] args, String sort) {
    MatrixCursor c = new MatrixCursor(new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE });
    if (URI.equals(uri)) c.addRow(new Object[] { "photo.jpg", file(getContext()).length() });
    return c;
  }
  @Override public Uri insert(Uri uri, ContentValues v) { throw new UnsupportedOperationException(); }
  @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
  @Override public int update(Uri uri, ContentValues v, String where, String[] args) { throw new UnsupportedOperationException(); }
}
